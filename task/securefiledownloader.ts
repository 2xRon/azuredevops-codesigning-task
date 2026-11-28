import fs = require("fs");
import http = require("http");
import path = require("path");
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import tl = require("azure-pipelines-task-lib/task");
import * as azuredevops from "azure-devops-node-api/WebApi";
import { ITaskAgentApi } from "azure-devops-node-api/TaskAgentApi";
import { IRequestHandler } from "azure-devops-node-api/interfaces/common/VsoBaseInterfaces";

export class SecureFileDownloader {
    serverConnection: azuredevops.WebApi;
    private readonly downloadId = randomUUID();

    constructor() {
        const serverUrl = tl.getVariable("System.TeamFoundationCollectionUri");
        const serverCreds = tl.getEndpointAuthorizationParameter("SYSTEMVSSCONNECTION", "ACCESSTOKEN", false);
        if (!serverUrl || !serverCreds) {
            throw new Error("Azure DevOps server URL and job access token are required to download the secure file.");
        }
        let authHandler: IRequestHandler = azuredevops.getPersonalAccessTokenHandler(serverCreds);
        this.serverConnection = new azuredevops.WebApi(serverUrl, authHandler);
    }

    async downloadSecureFile(secureFileId: string): Promise<string> {
        const tempDownloadPath: string = this.getSecureFileTempDownloadPath(secureFileId);

        tl.debug("Downloading secure file contents to: " + tempDownloadPath);
        const agentApi: ITaskAgentApi = await this.serverConnection.getTaskAgentApi();
        const project = tl.getVariable("System.TeamProject");
        if (!project) {
            throw new Error("System.TeamProject is required to download the secure file.");
        }
        const ticket = tl.getSecureFileTicket(secureFileId);
        if (!ticket) {
            throw new Error("The job did not provide an authorization ticket for the secure file.");
        }
        const secureFile = await agentApi.downloadSecureFile(
            project,
            secureFileId,
            ticket,
            false);

        // The API returns the raw response whatever its status, so an error page would otherwise be saved as the PFX.
        const response = secureFile as http.IncomingMessage;
        if (typeof response.statusCode === "number" && (response.statusCode < 200 || response.statusCode > 299)) {
            response.resume();
            throw new Error(`Downloading secure file ${secureFileId} failed: HTTP ${response.statusCode} ${response.statusMessage ?? ""}`.trim());
        }

        await pipeline(secureFile, fs.createWriteStream(tempDownloadPath, { flags: "wx" }));
        tl.debug("Downloaded secure file contents to: " + tempDownloadPath);
        return tempDownloadPath;
    }

    deleteSecureFile(secureFileId: string): void {
        const tempDownloadPath: string = this.getSecureFileTempDownloadPath(secureFileId);
        if (tl.exist(tempDownloadPath)) {
            tl.debug("Deleting secure file at: " + tempDownloadPath);
            fs.unlinkSync(tempDownloadPath);
        }
    }

    getSecureFileTempDownloadPath(secureFileId: string): string {
        const fileName = tl.getSecureFileName(secureFileId);
        const tempDirectory = tl.getVariable("Agent.TempDirectory");
        if (!fileName || !tempDirectory) {
            throw new Error("Secure file name and Agent.TempDirectory are required to download the secure file.");
        }
        return path.join(tempDirectory, `${secureFileId}-${this.downloadId}-${path.basename(fileName)}`);
    }
}