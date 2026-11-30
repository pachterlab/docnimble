import AppKit

/// Word documents on disk: the parts the page writes (docx.js), zipped with the pictures; and the XML parts of a
/// .docx, unzipped for the page to read.
enum WordFile {
    /// Write a .docx: `parts` ({path: xml}) and the pictures `media` ([{name, path, width}]: the project file each one
    /// is drawn from, and its width as a fraction of the text width, or 0), found from `root`.
    static func write(parts: [String: String], media: [[String: Any]], root: URL, to url: URL) throws {
        let fm = FileManager.default
        let tmp = fm.temporaryDirectory.appendingPathComponent("Docnimble-docx-" + UUID().uuidString)
        try fm.createDirectory(at: tmp.appendingPathComponent("word/media"), withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmp) }
        var document = parts["word/document.xml"] ?? ""
        for m in media {
            guard let name = m["name"] as? String else { continue }
            let width = (m["width"] as? NSNumber)?.doubleValue ?? 0
            let (data, size) = picture(project: m["path"] as? String ?? "", root: root, jpeg: name.hasSuffix(".jpg"))
            try data.write(to: tmp.appendingPathComponent("word/media/" + name))
            // its size on the page: the fraction of the text width it was given, else its own (at most the text width)
            let textWidth = 6.0 * 914400
            var cx = width > 0 ? textWidth * width : min(textWidth, size.width / 72 * 914400)
            if cx <= 0 { cx = textWidth * 0.6 }
            let cy = size.width > 0 ? cx * size.height / size.width : cx * 0.75
            document = document.replacingOccurrences(of: "__CX_\(name)__", with: String(Int(cx)))
                .replacingOccurrences(of: "__CY_\(name)__", with: String(Int(cy)))
        }
        for (path, xml) in parts {
            let u = tmp.appendingPathComponent(path)
            try fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
            try (path == "word/document.xml" ? document : xml).write(to: u, atomically: true, encoding: .utf8)
        }
        try? fm.removeItem(at: url)
        // [Content_Types].xml first, as Word likes
        let top = ["[Content_Types].xml", "_rels", "docProps", "word", "customXml"].filter { fm.fileExists(atPath: tmp.appendingPathComponent($0).path) }
        let (status, out) = run("/usr/bin/zip", ["-X", "-r", "-q", url.path] + top, in: tmp)
        if status != 0 { throw NSError(domain: "Docnimble", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "zip failed: " + out]) }
    }

    /// The XML parts of a .docx: {path: text}.
    static func parts(of url: URL) throws -> [String: String] {
        let fm = FileManager.default
        let tmp = fm.temporaryDirectory.appendingPathComponent("Docnimble-docx-" + UUID().uuidString)
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmp) }
        let (status, out) = run("/usr/bin/unzip", ["-q", "-o", url.path, "-d", tmp.path], in: tmp)
        if status != 0 { throw NSError(domain: "Docnimble", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "This isn't a Word document Docnimble can read (\(out.trimmingCharacters(in: .whitespacesAndNewlines)))."]) }
        var parts: [String: String] = [:]
        if let e = fm.enumerator(at: tmp, includingPropertiesForKeys: nil) {
            for case let u as URL in e where ["xml", "rels"].contains(u.pathExtension) {
                if let t = Project.read(u) { parts[Project.relative(u, to: tmp)] = t }
            }
        }
        guard parts["word/document.xml"] != nil else {
            throw NSError(domain: "Docnimble", code: 1, userInfo: [NSLocalizedDescriptionKey: "There is no document in this file."])
        }
        return parts
    }

    /// The id of the Docnimble export a .docx came from (kept in its custom XML), when it did.
    static func exportID(_ parts: [String: String]) -> String? {
        for (p, t) in parts where p.hasPrefix("customXml/item") && t.contains("urn:docnimble:export") {
            if let r = t.range(of: #"<export id="([^"]*)""#, options: .regularExpression) {
                let s = String(t[r]).replacingOccurrences(of: "<export id=\"", with: "").dropLast()
                return s.isEmpty ? nil : String(s)
            }
        }
        return nil
    }

    /// The title a .docx gives itself (docProps/core.xml).
    static func title(_ parts: [String: String]) -> String? {
        guard let core = parts["docProps/core.xml"], let r = core.range(of: #"<dc:title>([^<]*)</dc:title>"#, options: .regularExpression) else { return nil }
        let t = String(core[r]).replacingOccurrences(of: "<dc:title>", with: "").replacingOccurrences(of: "</dc:title>", with: "")
        return t.isEmpty ? nil : t.replacingOccurrences(of: "&amp;", with: "&").replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
    }

    /// A picture of the project as PNG (or JPEG) bytes, with its size in points. PDF and EPS figures are drawn to PNG.
    static func picture(project path: String, root: URL, jpeg: Bool) -> (Data, NSSize) {
        let fm = FileManager.default
        var file: URL?
        for ext in ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps"] {
            let u = root.appendingPathComponent(path + ext)
            if !path.isEmpty, fm.fileExists(atPath: u.path), !(u.hasDirectoryPath) { file = u; break }
        }
        if let file, ["png", "jpg", "jpeg", "gif"].contains(file.pathExtension.lowercased()), let d = try? Data(contentsOf: file), let img = NSImage(data: d) {
            if (file.pathExtension.lowercased() == "png") != jpeg { return (d, img.size) }
        }
        guard let file, let img = NSImage(contentsOf: file), img.size.width > 0 else {
            // a placeholder for a picture that isn't there
            let img = NSImage(size: NSSize(width: 320, height: 200), flipped: false) { r in
                NSColor(white: 0.92, alpha: 1).setFill(); r.fill()
                ("Missing picture: " + path as NSString).draw(at: NSPoint(x: 12, y: 92), withAttributes: [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.darkGray])
                return true
            }
            return (png(img, scale: 1) ?? Data(), img.size)
        }
        return ((jpeg ? jpg(img) : png(img, scale: 2.5)) ?? Data(), img.size)
    }

    private static func bitmap(_ img: NSImage, scale: CGFloat) -> NSBitmapImageRep? {
        let w = Int(img.size.width * scale), h = Int(img.size.height * scale)
        guard w > 0, h > 0, let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4,
                                                       hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        rep.size = img.size
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor.white.setFill()
        NSRect(origin: .zero, size: img.size).fill()
        img.draw(in: NSRect(origin: .zero, size: img.size))
        NSGraphicsContext.restoreGraphicsState()
        return rep
    }
    private static func png(_ img: NSImage, scale: CGFloat) -> Data? { bitmap(img, scale: scale)?.representation(using: .png, properties: [:]) }
    private static func jpg(_ img: NSImage) -> Data? { bitmap(img, scale: 1)?.representation(using: .jpeg, properties: [.compressionFactor: 0.9]) }

    @discardableResult static func run(_ exe: String, _ args: [String], in dir: URL) -> (Int32, String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = args
        p.currentDirectoryURL = dir
        let pipe = Pipe()
        p.standardOutput = pipe; p.standardError = pipe; p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return (-1, error.localizedDescription) }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }
}

/// The .docx files sent out from a project, kept so a co-author's copy can be compared with what they were sent:
/// .docnimble/exports/<id>.docx.
struct WordExports {
    let dir: URL
    init(root: URL) { dir = root.appendingPathComponent(".docnimble/exports", isDirectory: true) }

    func keep(_ file: URL, id: String) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let to = dir.appendingPathComponent(id + ".docx")
        try? FileManager.default.removeItem(at: to)
        try FileManager.default.copyItem(at: file, to: to)
    }

    /// The export with this id, else (a copy that lost its id on the way, through Google Docs say) the latest one.
    func sent(id: String?) -> URL? {
        let fm = FileManager.default
        if let id, fm.fileExists(atPath: dir.appendingPathComponent(id + ".docx").path) { return dir.appendingPathComponent(id + ".docx") }
        let all = ((try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []).filter { $0.pathExtension == "docx" }
        return all.max { (Project.modified($0) ?? .distantPast) < (Project.modified($1) ?? .distantPast) }
    }
}
