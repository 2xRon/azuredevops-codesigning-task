import tmrm = require("azure-pipelines-task-lib/mock-run");

export function mockSecureFileDownload(tmr: tmrm.TaskMockRunner, certificatePath: string): void {
    tmr.registerMock("./securefiledownloader", {
        SecureFileDownloader: class {
            getSecureFileTempDownloadPath(): string { return certificatePath; }
            async downloadSecureFile(): Promise<string> { return certificatePath; }
            deleteSecureFile(): void { }
        }
    });
}
