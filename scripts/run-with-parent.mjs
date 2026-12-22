// Runs a program that must never outlive the bot. Windows does not close child programs when
// their parent is force-closed, but this pipe from the bot always ends with it.
import { spawn } from "node:child_process";

const [program, ...args] = process.argv.slice(2);
const child = spawn(program, args, { stdio: "ignore", windowsHide: true });
child.once("error", () => process.exit(1));
child.once("exit", code => process.exit(code ?? 1));
const close = () => { child.kill(); process.exit(0); };
process.stdin.on("end", close).on("close", close).on("error", close).resume();
