// Preloaded with --require by integration.test.cjs: stands in for the Azure DevOps secure file download
// by copying a local test PFX, so the real task, task library and signtool run without a server.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const source = process.env.CODESIGN_TEST_PFX_SOURCE;
const target = path.join(process.env.AGENT_TEMPDIRECTORY, 'certificate.pfx');

class SecureFileDownloader {
    getSecureFileTempDownloadPath() {
        return target;
    }

    async downloadSecureFile() {
        console.log('stub: download');
        fs.copyFileSync(source, target);
        return target;
    }

    deleteSecureFile() {
        console.log('stub: delete');
        fs.rmSync(target, { force: true });
    }
}

const load = Module._load;
Module._load = function (request, parent, isMain) {
    return request === './securefiledownloader' ? { SecureFileDownloader } : load.call(this, request, parent, isMain);
};
