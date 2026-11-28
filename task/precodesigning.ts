import path = require("path");
import tl = require("azure-pipelines-task-lib/task");
import * as sec from "./securefiledownloader";

async function run(): Promise<void> {
    try {
        tl.setResourcePath(path.join(__dirname, "task.json"));
        if (process.platform !== "win32") {
            throw new Error("Code Signing requires a Windows agent.");
        }
        const secureFileId = tl.getInputRequired("secureFileId");
        const secureFileHelper = new sec.SecureFileDownloader();
        // Register cleanup before downloading so a failed transfer is also removed.
        tl.setTaskVariable("SECURE_FILE_PATH", secureFileHelper.getSecureFileTempDownloadPath(secureFileId), true);
        await secureFileHelper.downloadSecureFile(secureFileId);
    } catch (err) {
        tl.setResult(tl.TaskResult.Failed, err instanceof Error ? err.message : String(err));
    }
}

run();
