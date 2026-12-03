// Starts the app. VS Code's terminal sets ELECTRON_RUN_AS_NODE, which makes
// Electron run as plain Node with no window, so clear it first.
//   npm start
//   npm run smoke                          (loads the sample files in test/fixtures)
//   npm run smoke -- my-orders.csv         (loads that file instead)
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const smoke = process.argv.indexOf("--smoke");
if (smoke >= 0) {
  env.TALLYJAY_SMOKE = path.join(root, ".smoke", "smoke.png");
  env.TALLYJAY_USER_DATA = path.join(root, ".smoke", "profile");
  let files = process.argv.slice(smoke + 1).map((f) => path.resolve(f));
  if (!files.length) {
    const dir = path.join(root, "test", "fixtures");
    files = fs.readdirSync(dir).filter((f) => /\.(csv|tsv|txt)$/i.test(f)).sort().map((f) => path.join(dir, f));
  }
  env.TALLYJAY_SMOKE_FILES = files.join("|");
  fs.rmSync(path.join(root, ".smoke"), { recursive: true, force: true }); // start from an empty list every time
  fs.mkdirSync(path.join(root, ".smoke"), { recursive: true });
}
const child = spawn(electron, ["."], { stdio: "inherit", env, cwd: root });
child.on("exit", (code) => process.exit(code ?? 0));
