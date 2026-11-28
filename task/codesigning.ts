import path = require("path");
import tl = require("azure-pipelines-task-lib/task");
import { ToolRunner } from "azure-pipelines-task-lib/toolrunner";
import fs = require("fs");

async function sign(signToolPath: string, filePath: string, hashingAlgorithm: string, timeServer: string, signCertPassword: string, description: string | undefined, timestampProtocol: string): Promise<number> {
  const signToolRunner: ToolRunner = tl.tool(signToolPath);
  const secureFilePath = tl.getTaskVariable("SECURE_FILE_PATH");
  if (!secureFilePath) {
    throw new Error("The signing certificate was not downloaded by the pre-job task.");
  }
  console.log("Signing file: " + filePath);

  signToolRunner.arg("sign");
  signToolRunner.arg(["/fd", hashingAlgorithm]);
  if (timestampProtocol === "rfc3161") {
    signToolRunner.arg(["/tr", timeServer, "/td", "SHA256"]);
  } else {
    signToolRunner.arg(["/t", timeServer]);
  }
  signToolRunner.arg(["/f", secureFilePath]);
  signToolRunner.arg(["/p", signCertPassword]);
  if(description) {
    signToolRunner.arg(["/d", description]);
  }
  signToolRunner.arg(filePath);

  return signToolRunner.exec({ silent: false });
}

async function run(): Promise<void> {
  try {
    tl.setResourcePath(path.join(__dirname, "task.json"));

    if (process.platform !== "win32") {
      throw new Error("Code Signing requires a Windows agent.");
    }
    const signCertPassword = tl.getInputRequired("signCertPassword");
    tl.setSecret(signCertPassword);
    const timeServer = tl.getInputRequired("timeServer");
    const hashingAlgorithm = tl.getInputRequired("hashingAlgorithm");
    const filesPattern = tl.getInputRequired("files");
    const signToolLocationMethod = tl.getInput("signToolLocationMethod", false) || "builtin";
    const description = tl.getInput("description", false);
    const timestampProtocol = tl.getInput("timestampProtocol", false) || "authenticode";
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

    const filesToSign = tl.findMatch(tl.getVariable("System.DefaultWorkingDirectory") || process.cwd(), filesPattern.split(/\r?\n/).filter(pattern => pattern.trim().length > 0));
    if (!filesToSign || filesToSign.length === 0) {
      throw new Error(tl.loc("NoMatchingFiles", filesPattern));
    }
    for (let filePath of filesToSign) {
      const exitCode = await sign(signToolPath, filePath, hashingAlgorithm, timeServer, signCertPassword, description, timestampProtocol);
      if (exitCode !== 0) {
        throw new Error(`SignTool failed with exit code ${exitCode} for ${filePath}`);
      }
      console.log("Job Finished: Successfully signed file " + filePath + " with given certificate.");
    }
  } catch (err) {
    tl.setResult(tl.TaskResult.Failed, `${err}`);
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