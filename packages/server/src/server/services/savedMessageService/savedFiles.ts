import path from "path";

/** Characters kept in a folder or file name built from a guid or a sender's file name; anything else becomes "_". */
export const safeName = (value: string | null | undefined, fallback = "file"): string => {
    const cleaned = (value ?? "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
    return cleaned.length > 0 ? cleaned.slice(0, 200) : fallback;
};

/** The folder holding all saved attachments of one message. */
export const savedMessageDir = (root: string, messageGuid: string) => path.join(root, safeName(messageGuid, "message"));

/**
 * Where a message's attachment is kept: `<root>/<message guid>/<attachment guid>/<file name>`. The attachment's own
 * folder keeps two attachments with the same file name apart.
 */
export const savedAttachmentPath = (
    root: string,
    messageGuid: string,
    attachmentGuid: string,
    fileName: string | null | undefined
) =>
    path.join(
        savedMessageDir(root, messageGuid),
        safeName(attachmentGuid, "attachment"),
        safeName(path.basename(fileName ?? ""), "file")
    );
