import AppKit

// writing to a process that has just exited (latexmk, a shell) raises SIGPIPE, which would end the app
signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
