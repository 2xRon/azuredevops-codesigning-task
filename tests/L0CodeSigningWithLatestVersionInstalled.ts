import mockanswer = require("azure-pipelines-task-lib/mock-answer");
import tmrm = require("azure-pipelines-task-lib/mock-run");
import path = require("path");
import { mockSecureFileDownload } from "./secureFileMock";

let taskPath: string = path.join(__dirname, "../task", "codesigning.js");
let tmr: tmrm.TaskMockRunner = new tmrm.TaskMockRunner(taskPath);

const secureFileId: string = "THESECUREFILEID";
const signCertPassword: string = "PASSWORD";
const timeServer: string = "http://timestamp.digicert.com";
const hashingAlgorithm: string = "SHA256";
const fileToSign: string = "DllToSign.dll";
const description: string = "Description of dll";

const signToolPath: string = "C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.18362.0\\x64\\signtool.exe";
const certificatePath: string = path.join(__dirname, "./test-files", "TestCertificate.pfx");
const filePaths: string = "DllToSign.dll";
tmr.setInput("secureFileId", secureFileId);
tmr.setInput("signCertPassword", signCertPassword);
tmr.setInput("timeServer", timeServer);
tmr.setInput("hashingAlgorithm", hashingAlgorithm);
tmr.setInput("files", filePaths);
tmr.setInput("description", description);
tmr.setInput("signToolLocationMethod", "latest");
mockSecureFileDownload(tmr, certificatePath);

tmr.registerMock("fs", {
    existsSync: (filePath: string) => filePath === "C:\\Program Files (x86)\\Windows Kits\\10\\bin\\" || filePath === signToolPath,
    readdirSync: () => ["10.0.18362.0", "10.0.9.0", "10.0.10000.0"]
});

const answers: Required<Pick<mockanswer.TaskLibAnswers, "exec" | "findMatch">> = {
    findMatch: {
        "DllToSign.dll": [
            "DllToSign.dll"
        ]
    },
    exec: {}
};
answers.exec[`${signToolPath} sign /fd ${hashingAlgorithm} /tr ${timeServer} /td SHA256 /f ${certificatePath} /p ${signCertPassword} /d ${description} ${fileToSign}`] = {
    code: 0,
    stdout: `Successfully signed ${fileToSign}`
};

tmr.setAnswers(answers);
tmr.run();