import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/// A photo or file already sent to the Mac, waiting to go out with the next message.
struct Attachment: Identifiable {
    let file: Uploaded
    let thumb: UIImage?
    var id: String { file.path }
}

/// The "+" in a Bot's message field: a photo from the library, a new photo, or a file.
struct AttachButton: View {
    /// How many more this message can take. The Mac allows ten.
    let room: Int
    let add: (_ name: String, _ data: Data, _ thumb: UIImage?) async -> Void
    @EnvironmentObject private var model: AppModel
    @State private var showPhotos = false
    @State private var showCamera = false
    @State private var showFiles = false
    @State private var photos: [PhotosPickerItem] = []

    var body: some View {
        Menu {
            Button("Photo library", systemImage: "photo.on.rectangle") { showPhotos = true }
            if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Take a photo", systemImage: "camera") { showCamera = true } }
            Button("Choose a file", systemImage: "folder") { showFiles = true }
        } label: {
            Image(systemName: "plus").font(.system(size: 19, weight: .regular)).foregroundStyle(room > 0 ? Theme.text : Theme.faint)
                .frame(width: 50, height: 50).background(Circle().fill(Theme.float).floatShadow()).contentShape(Circle())
        }
        .disabled(room <= 0)
        .accessibilityLabel("Attach a photo or a file")
        .photosPicker(isPresented: $showPhotos, selection: $photos, maxSelectionCount: max(room, 1), matching: .images)
        .onChange(of: photos) {
            let picked = photos
            guard !picked.isEmpty else { return }
            photos = []
            Task { for item in picked { await addPhoto(item) } }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in Task { await addImage(image, name: "Photo.jpg") } }.ignoresSafeArea()
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            Task { for url in urls.prefix(max(room, 0)) { await addFile(url) } }
        }
    }

    private func addPhoto(_ item: PhotosPickerItem) async {
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
            model.error = "That photo could not be read."
            return
        }
        await addImage(image, name: "Photo.jpg")
    }

    /// Photos leave the phone as JPEG: the Mac does not read an iPhone's own photo format as a picture.
    private func addImage(_ image: UIImage, name: String) async {
        guard let jpeg = Media.attachmentJPEG(image) else { model.error = "That photo could not be read."; return }
        await add(name, jpeg, image.preparingThumbnail(of: CGSize(width: 160, height: 160)))
    }

    private func addFile(_ url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let name = url.lastPathComponent
        guard let data = await Task.detached(operation: { try? Data(contentsOf: url) }).value else { model.error = "\(name) could not be read."; return }
        guard data.count <= 20_000_000 else { model.error = "\(name) is larger than 20 MB, the most the Mac takes."; return }
        // A picture chosen as a file in a format the Mac does not read is converted like a photo, so the Bot can see it.
        let known = ["png", "jpg", "jpeg", "gif", "webp"].contains(url.pathExtension.lowercased())
        if !known, UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true, let image = UIImage(data: data) {
            await addImage(image, name: url.deletingPathExtension().lastPathComponent + ".jpg")
        } else {
            await add(name, data, known ? UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 160, height: 160)) : nil)
        }
    }
}

/// What is attached to the message being written: small pictures and named files, each with a way to take it off.
struct AttachmentStrip: View {
    @Binding var attached: [Attachment]
    let uploading: Int

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(attached) { item in
                    Group {
                        if let thumb = item.thumb {
                            Image(uiImage: thumb).resizable().scaledToFill().frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        } else {
                            HStack(spacing: 6) {
                                Image(systemName: "doc").font(.system(size: 13, weight: .medium))
                                Text(item.file.name).font(.small).lineLimit(1).frame(maxWidth: 150, alignment: .leading)
                            }
                            .foregroundStyle(Theme.text).padding(.horizontal, 11).frame(height: 56)
                            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                    }
                    .overlay(alignment: .topTrailing) {
                        Button { attached.removeAll { $0.id == item.id } } label: {
                            Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.onBubbleUser)
                                .frame(width: 20, height: 20).background(Theme.bubbleUser, in: Circle())
                                .frame(width: 32, height: 32, alignment: .topTrailing).contentShape(Rectangle())
                        }
                        .offset(x: 6, y: -6)
                        .accessibilityLabel("Remove \(item.thumb == nil ? item.file.name : "photo")")
                    }
                }
                if uploading > 0 {
                    ProgressView().frame(width: 56, height: 56)
                        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .accessibilityLabel("Sending to your Mac")
                }
            }
            .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 0)
        }
    }
}

/// The camera, for a photo to send. Not offered where there is no camera (the simulator).
struct CameraPicker: UIViewControllerRepresentable {
    let taken: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.taken(image) }
            parent.dismiss()
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}
