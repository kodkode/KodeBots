import SwiftUI
import UIKit

/// Getting a picture into a form the Mac takes. iPhone photos are HEIC, which the Mac does not read as an
/// image, and they are far larger than a Bot needs, so every picture leaves the phone as a JPEG of modest size.
enum Media {
    /// A photo to attach to a message: at most 2048 points on its long side, and under 4 MB so the model is shown it.
    static func attachmentJPEG(_ image: UIImage) -> Data? {
        let scaled = fitted(image, longSide: 2048)
        for quality in [0.82, 0.7, 0.55, 0.4] as [CGFloat] {
            if let data = scaled.jpegData(compressionQuality: quality), data.count <= 3_800_000 { return data }
        }
        return fitted(image, longSide: 1024).jpegData(compressionQuality: 0.6)
    }

    /// A Bot's picture: the middle square of the photo, 512 points a side. The Mac's limit is 2 MB.
    static func avatarJPEG(_ image: UIImage) -> Data? {
        let side = min(image.size.width, image.size.height)
        guard side > 0 else { return nil }
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = true
        let out = UIGraphicsImageRenderer(size: CGSize(width: 512, height: 512), format: format).image { _ in
            let scale = 512 / side
            let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
            image.draw(in: CGRect(x: (512 - size.width) / 2, y: (512 - size.height) / 2, width: size.width, height: size.height))
        }
        return out.jpegData(compressionQuality: 0.85)
    }

    /// The same picture, no longer than this on its long side, upright, and without the photo's location data.
    private static func fitted(_ image: UIImage, longSide: CGFloat) -> UIImage {
        let longest = max(image.size.width, image.size.height)
        let scale = longest > longSide ? longSide / longest : 1
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    }
}
