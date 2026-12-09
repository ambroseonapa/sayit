// The extension and the desktop app share one file of logic (prompts, providers, helpers).
// It lives in extension/shared.js; this copies it into the desktop app before running or building.
const fs = require("fs");
const path = require("path");
const from = path.join(__dirname, "..", "..", "extension", "shared.js");
const to = path.join(__dirname, "..", "src", "shared.js");
if (fs.existsSync(from)) { fs.copyFileSync(from, to); console.log("shared.js synced from extension/"); }
// The liquid glass material (glass.js) is shared the same way.
const g1 = path.join(__dirname, "..", "..", "extension", "glass.js"), g2 = path.join(__dirname, "..", "src", "glass.js");
if (fs.existsSync(g1)) { fs.copyFileSync(g1, g2); console.log("glass.js synced from extension/"); }
// The History page is shared too.
for (const f of ["history.html", "history.js"]) {
  const a = path.join(__dirname, "..", "..", "extension", f), b = path.join(__dirname, "..", "src", f);
  if (fs.existsSync(a)) { fs.copyFileSync(a, b); console.log(f + " synced from extension/"); }
}
