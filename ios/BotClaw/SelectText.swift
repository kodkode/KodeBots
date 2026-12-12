import SwiftUI
import UIKit

/// A message opened as plain text, so any part of it can be selected. The selection's menu has "Add to chat",
/// which puts those words into the message field as a quote for you to write under.
struct SelectTextSheet: View {
    @Environment(\.dismiss) private var dismiss
    let text: String
    let botId: String

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Select text") { dismiss() }
            SelectableText(text: text) { picked in
                Prefill.put(picked, into: botId, quote: true)
                Haptics.tap()
                dismiss()
            }
            .padding(.horizontal, 18)
            Text("Select some words, then choose Add to chat.").font(.tiny).foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity).padding(.vertical, 10)
        }
        .sheetStyle()
    }
}

private struct SelectableText: UIViewRepresentable {
    let text: String
    let add: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(add: add) }
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .callout)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(Theme.text)
        view.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 20, right: 0)
        view.alwaysBounceVertical = true
        view.delegate = context.coordinator
        view.text = text
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) { if view.text != text { view.text = text } }

    final class Coordinator: NSObject, UITextViewDelegate {
        let add: (String) -> Void
        init(add: @escaping (String) -> Void) { self.add = add }
        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard range.length > 0, let picked = (textView.text as NSString?)?.substring(with: range) else { return UIMenu(children: suggestedActions) }
            let action = UIAction(title: "Add to chat", image: UIImage(systemName: "text.quote")) { [add] _ in add(picked) }
            return UIMenu(children: [action] + suggestedActions)
        }
    }
}
