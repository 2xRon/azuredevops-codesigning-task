import path = require("path");
import tl = require("azure-pipelines-task-lib/task");
import { ToolRunner } from "azure-pipelines-task-lib/toolrunner";
import fs = require("fs");
import * as sec from "./securefiledownloader";

const globSyntax = /[*?[\]{}]|[@+!]\(/;

async function sign(signToolPath: string, certificatePath: string, filePath: string, hashingAlgorithm: string, timeServer: string, signCertPassword: string, description: string | undefined, timestampProtocol: string): Promise<number> {
  const signToolRunner: ToolRunner = tl.tool(signToolPath);
  console.log("Signing file: " + filePath);

  signToolRunner.arg("sign");
  signToolRunner.arg(["/fd", hashingAlgorithm]);
  if (timestampProtocol === "rfc3161") {
    signToolRunner.arg(["/tr", timeServer, "/td", "SHA256"]);
  } else {
    signToolRunner.arg(["/t", timeServer]);
  }
  signToolRunner.arg(["/f", certificatePath]);
  signToolRunner.arg(["/p", signCertPassword]);
  if(description) {
    signToolRunner.arg(["/d", description]);
  }
  signToolRunner.arg(filePath);

  // Otherwise exec rejects on failure with a message that doesn't name the file.
  return signToolRunner.exec({ silent: false, ignoreReturnCode: true });
}

/**
 * Lines that are existing files taken literally are used as-is, so exact paths containing glob
 * characters such as [ ] still match. The rest go to findMatch; any of those without glob syntax
 * must match, so a missing exact path fails instead of being skipped.
 */
function resolveFilesToSign(root: string, filesInput: string): string[] {
  const isExcludeOrComment = (line: string) => /^[!#]/.test(line);
  const exactFiles: string[] = [];
  const globs: string[] = [];
  for (const line of filesInput.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0)) {
    const candidate = path.resolve(root, line);
    if (!isExcludeOrComment(line) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      exactFiles.push(candidate);
    } else {
      globs.push(line);
    }
  }

  const key = (file: string) => path.resolve(root, file).toLowerCase();
  const matched = globs.length > 0 ? tl.findMatch(root, globs) : [];
  const matchedKeys = new Set(matched.map(key));
  for (const line of globs.filter(line => !isExcludeOrComment(line) && !globSyntax.test(line))) {
    if (!matchedKeys.has(key(line))) {
      throw new Error(tl.loc("FileNotFound", line));
    }
  }

  const files = new Map<string, string>();
  for (const file of [...exactFiles, ...matched]) {
    if (!files.has(key(file))) {
      files.set(key(file), file);
    }
  }
  return [...files.values()];
}

async function run(): Promise<void> {
  let downloader: sec.SecureFileDownloader | undefined;
  let secureFileId = "";
  let certificatePath: string | undefined;
  try {
    tl.setResourcePath(path.join(__dirname, "task.json"));

    if (process.platform !== "win32") {
      throw new Error("Code Signing requires a Windows agent.");
    }
    secureFileId = tl.getInputRequired("secureFileId");
    const signCertPassword = tl.getInputRequired("signCertPassword");
    tl.setSecret(signCertPassword);
    const timeServer = tl.getInputRequired("timeServer");
    const hashingAlgorithm = tl.getInputRequired("hashingAlgorithm");
    const filesPattern = tl.getInputRequired("files");
    const signToolLocationMethod = tl.getInput("signToolLocationMethod", false) || "builtin";
    const description = tl.getInput("description", false);
    const timestampProtocol = tl.getInput("timestampProtocol", false) || "rfc3161";
    if (!["authenticode", "rfc3161"].includes(timestampProtocol)) {
      throw new Error(`Unsupported timestamp protocol: ${timestampProtocol}`);
    }
    let signToolPath: string = path.resolve(__dirname, "./signtool.exe");

    if (signToolLocationMethod === "location") {
      const customSignToolPath = tl.getInputRequired("signToolLocation");
      if (path.basename(customSignToolPath).toLowerCase() !== "signtool.exe") {
        throw `The path ${customSignToolPath} is invalid. Please use only valid files (signtool.exe).`
      }

      if (fs.existsSync(customSignToolPath)) {
        signToolPath = path.resolve(customSignToolPath);
      } else {
        throw `There is no signtool available at ${customSignToolPath}`;
      }
    } else if (signToolLocationMethod === "latest") {
      signToolPath = getLatestSignToolExe();
    } else if (signToolLocationMethod !== "builtin") {
      throw new Error(`Unsupported SignTool location method: ${signToolLocationMethod}`);
    }

    const filesToSign = resolveFilesToSign(tl.getVariable("System.DefaultWorkingDirectory") || process.cwd(), filesPattern);
    if (filesToSign.length === 0) {
      throw new Error(tl.loc("NoMatchingFiles", filesPattern));
    }

    downloader = new sec.SecureFileDownloader();
    certificatePath = downloader.getSecureFileTempDownloadPath(secureFileId);
    // Registered before the download so the post-job removes a partial file if this step is killed.
    tl.setTaskVariable("SECURE_FILE_PATH", certificatePath, true);
    await downloader.downloadSecureFile(secureFileId);

    for (const filePath of filesToSign) {
      const exitCode = await sign(signToolPath, certificatePath, filePath, hashingAlgorithm, timeServer, signCertPassword, description, timestampProtocol);
      if (exitCode !== 0) {
        throw new Error(`SignTool failed with exit code ${exitCode} for ${filePath}`);
      }
      console.log("Job Finished: Successfully signed file " + filePath + " with given certificate.");
    }
  } catch (err) {
    tl.setResult(tl.TaskResult.Failed, `${err}`);
  } finally {
    if (downloader && certificatePath) {
      try {
        downloader.deleteSecureFile(secureFileId);
      } catch (err) {
        tl.setResult(tl.TaskResult.Failed, tl.loc("DeleteSecureFileFailed", err instanceof Error ? err.message : String(err)));
      }
    }
  }
}

function getLatestSignToolExe(): string {
  let windowsKitDir: string = "C:\\Program Files (x86)\\Windows Kits\\10\\bin\\";
  if (!fs.existsSync(windowsKitDir)) {
    throw `There is no Windows 10 SDK installed at ${windowsKitDir}. You can choose a signtool with a custom path or use the built-in version.`;
  }

  const versions = fs.readdirSync(windowsKitDir).filter(version => /^\d+\.\d+\.\d+\.\d+$/.test(version));
  versions.sort((left, right) => {
    const a = left.split(".").map(Number);
    const b = right.split(".").map(Number);
    for (let index = 0; index < a.length; index++) {
      if (a[index] !== b[index]) {
        return b[index] - a[index];
      }
    }
    return 0;
  });
  const latestWindowsSdkVersion = versions[0];
  if (!latestWindowsSdkVersion) {
    throw new Error(`No versioned Windows SDK was found in ${windowsKitDir}`);
  }
  const x64BitSignTool = path.join(windowsKitDir, latestWindowsSdkVersion, "x64", "signtool.exe");
  if (fs.existsSync(x64BitSignTool)) {
    return x64BitSignTool;
  }
  const x86BitSignTool = path.join(windowsKitDir, latestWindowsSdkVersion, "x86", "signtool.exe");
  if (fs.existsSync(x86BitSignTool)) {
    return x86BitSignTool;
  }
  throw `No supported version for signtool installed in ${windowsKitDir}${latestWindowsSdkVersion}`;
}

run();
