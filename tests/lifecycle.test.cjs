const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable, Writable } = require('node:stream');

function loadTask(name, mocks) {
    const file = path.join(__dirname, '..', 'task', `${name}.js`);
    const exports = {};
    const result = vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
        exports, __dirname: path.dirname(file), process, Error,
        console: { log() {} },
        require: id => Object.hasOwn(mocks, id) ? mocks[id] : require(id)
    }, { filename: file });
    return { exports, result };
}

function taskLibrary(inputs = {}) {
    const results = [];
    const secrets = [];
    const variables = new Map();
    return {
        results, secrets, variables, TaskResult: { Failed: 'Failed' },
        setResourcePath() {}, debug() {},
        getInput: name => inputs[name],
        getInputRequired: name => {
            if (!inputs[name]) {
                throw new Error(`Input required: ${name}`);
            }
            return inputs[name];
        },
        getVariable: () => undefined,
        getTaskVariable: name => variables.get(name),
        setTaskVariable: (name, value, secret) => {
            variables.set(name, value);
            if (secret) secrets.push(value);
        },
        setSecret: value => secrets.push(value),
        setResult: (status, message) => results.push({ status, message }),
        loc: (name, detail) => `${name}: ${detail}`,
        exist: file => fs.existsSync(file)
    };
}

function fakeDownloader(events, options) {
    return class {
        constructor() {
            if (options.constructorError) throw options.constructorError;
            events.push('construct');
        }
        getSecureFileTempDownloadPath(id) {
            events.push(`path:${id}`);
            return 'certificate.pfx';
        }
        async downloadSecureFile(id) {
            events.push(`download:${id}`);
            if (options.downloadError) throw options.downloadError;
            return 'certificate.pfx';
        }
        deleteSecureFile(id) {
            events.push(`delete:${id}`);
            if (options.deleteError) throw options.deleteError;
        }
    };
}

describe('Node 24 signing lifecycle', () => {
    const inputs = {
        secureFileId: 'id', signCertPassword: 'test-password', timeServer: 'http://timestamp.digicert.com',
        hashingAlgorithm: 'SHA256', files: 'output\\*.@(exe|dll)'
    };

    async function sign(overrides = {}, options = {}) {
        const lib = taskLibrary({ ...inputs, ...overrides });
        const calls = [];
        const events = [];
        lib.findMatch = (root, patterns) => {
            lib.patterns = patterns;
            events.push('findMatch');
            return options.files || ['output.dll', 'output.exe'];
        };
        const setTaskVariable = lib.setTaskVariable;
        lib.setTaskVariable = (name, value, secret) => {
            events.push(`variable:${name}`);
            setTaskVariable(name, value, secret);
        };
        lib.tool = tool => {
            const args = [];
            return {
                arg: arg => args.push(...(Array.isArray(arg) ? arg : [arg])),
                exec: async execOptions => {
                    calls.push({ tool, args, execOptions });
                    events.push('sign');
                    return options.exitCode || 0;
                }
            };
        };
        const mocks = {
            'azure-pipelines-task-lib/task': lib,
            './securefiledownloader': { SecureFileDownloader: fakeDownloader(events, options) }
        };
        if (options.fs) mocks.fs = options.fs;
        await loadTask('codesigning', mocks).result;
        return { lib, calls, events };
    }

    it('signs both EXE and DLL with RFC 3161 timestamps by default and masks the password', async () => {
        const { lib, calls } = await sign();
        assert.equal(lib.results.length, 0);
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[0].args, ['sign', '/fd', 'SHA256', '/tr', inputs.timeServer, '/td', 'SHA256', '/f', 'certificate.pfx', '/p', inputs.signCertPassword, 'output.dll']);
        assert.deepEqual(lib.secrets, [inputs.signCertPassword, 'certificate.pfx']);
    });

    it('uses legacy Authenticode timestamps when selected', async () => {
        const { calls } = await sign({ timestampProtocol: 'authenticode' });
        assert.deepEqual(calls[0].args.slice(3, 5), ['/t', inputs.timeServer]);
    });

    it('accepts multiple newline-separated file patterns', async () => {
        const { lib } = await sign({ files: 'output\\*.exe\r\noutput\\*.dll' });
        assert.deepEqual(Array.from(lib.patterns), ['output\\*.exe', 'output\\*.dll']);
    });

    it('downloads the certificate only after finding files, registers cleanup first, and deletes it after signing', async () => {
        const { events } = await sign();
        assert.deepEqual(events, ['findMatch', 'construct', 'path:id', 'variable:SECURE_FILE_PATH', 'download:id', 'sign', 'sign', 'delete:id']);
    });

    it('fails with no matches and downloads nothing', async () => {
        const { lib, calls, events } = await sign({}, { files: [] });
        assert.equal(calls.length, 0);
        assert.match(lib.results[0].message, /NoMatchingFiles/);
        assert.equal(events.includes('construct'), false);
    });

    it('fails when an exact path does not exist', async () => {
        const { lib, calls, events } = await sign({ files: 'output.dll\r\nmissing\\App.dll' }, { files: ['output.dll'] });
        assert.equal(calls.length, 0);
        assert.match(lib.results[0].message, /FileNotFound: missing\\App\.dll/);
        assert.equal(events.includes('construct'), false);
    });

    it('signs an existing exact path literally, even when it contains glob characters', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codesigning-exact-'));
        try {
            const file = path.join(directory, 'lib[1]', 'App.dll');
            fs.mkdirSync(path.dirname(file));
            fs.writeFileSync(file, 'test output');
            const { lib, calls } = await sign({ files: file });
            assert.equal(lib.results.length, 0);
            assert.equal(lib.patterns, undefined);
            assert.equal(calls.length, 1);
            assert.equal(calls[0].args.at(-1), file);
        } finally {
            fs.rmSync(directory, { recursive: true });
        }
    });

    it('names the file and still deletes the certificate on a SignTool error', async () => {
        const { lib, calls, events } = await sign({}, { exitCode: 1 });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].execOptions.ignoreReturnCode, true);
        assert.match(lib.results[0].message, /SignTool failed with exit code 1 for output\.dll/);
        assert.equal(events.at(-1), 'delete:id');
    });

    it('reports a failed download, signs nothing and deletes the partial file', async () => {
        const { lib, calls, events } = await sign({}, { downloadError: new Error('download failed') });
        assert.equal(calls.length, 0);
        assert.match(lib.results[0].message, /download failed/);
        assert.equal(events.at(-1), 'delete:id');
    });

    it('reports downloader constructor failures', async () => {
        const { lib, calls, events } = await sign({}, { constructorError: new Error('missing credentials') });
        assert.equal(calls.length, 0);
        assert.match(lib.results[0].message, /missing credentials/);
        assert.equal(events.some(event => event.startsWith('delete')), false);
    });

    it('fails explicitly if deleting the certificate fails', async () => {
        const { lib } = await sign({}, { deleteError: new Error('access denied') });
        assert.match(lib.results.at(-1).message, /DeleteSecureFileFailed: access denied/);
    });

    it('rejects unsupported timestamp and tool-location values', async () => {
        for (const override of [{ timestampProtocol: 'invalid' }, { signToolLocationMethod: 'invalid' }]) {
            const { lib, calls, events } = await sign(override);
            assert.equal(calls.length, 0);
            assert.match(lib.results[0].message, /Unsupported/);
            assert.equal(events.includes('construct'), false);
        }
    });

    it('selects the newest SDK numerically and falls back to x86', async () => {
        const sdk = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\';
        const expected = path.join(sdk, '10.0.26100.0', 'x86', 'signtool.exe');
        const { lib, calls } = await sign({ signToolLocationMethod: 'latest' }, {
            fs: { existsSync: file => file === sdk || file === expected, readdirSync: () => ['10.0.9.0', '10.0.26100.0', 'unversioned'] }
        });
        assert.equal(lib.results.length, 0);
        assert.equal(calls[0].tool, expected);
    });

    it('fails clearly when no versioned SDK exists', async () => {
        const { lib, calls } = await sign({ signToolLocationMethod: 'latest' }, {
            fs: { existsSync: () => true, readdirSync: () => ['unversioned'] }
        });
        assert.equal(calls.length, 0);
        assert.match(lib.results[0].message, /No versioned Windows SDK/);
    });

    it('removes a leftover certificate in the post-job', async () => {
        const lib = taskLibrary();
        lib.variables.set('SECURE_FILE_PATH', 'certificate.pfx');
        let deleted;
        lib.exist = () => true;
        await loadTask('postcodesigning', {
            'azure-pipelines-task-lib/task': lib, fs: { unlinkSync: file => { deleted = file; } }
        }).result;
        assert.equal(deleted, 'certificate.pfx');
        assert.equal(lib.results.length, 0);
    });

    it('fails explicitly if post-job cleanup fails', async () => {
        const lib = taskLibrary();
        lib.variables.set('SECURE_FILE_PATH', 'certificate.pfx');
        lib.exist = () => true;
        await loadTask('postcodesigning', {
            'azure-pipelines-task-lib/task': lib, fs: { unlinkSync: () => { throw new Error('access denied'); } }
        }).result;
        assert.match(lib.results[0].message, /DeleteSecureFileFailed: access denied/);
    });

    it('runs the main step and post-job on Node24 only, with no pre-job', () => {
        const manifest = require('../task/task.json');
        assert.equal(manifest.prejobexecution, undefined);
        for (const phase of ['execution', 'postjobexecution']) {
            assert.deepEqual(Object.keys(manifest[phase]), ['Node24']);
        }
        assert.equal(manifest.minimumAgentVersion, '4.265.1');
        assert.equal(manifest.version.Major, 3);
    });
});

describe('Secure file streaming', function () {
    this.timeout(5000);
    let directory;
    beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codesigning-download-')); });
    afterEach(() => { fs.rmSync(directory, { recursive: true }); });

    function downloader(stream, fsMock) {
        const lib = taskLibrary();
        lib.getVariable = name => ({
            'System.TeamFoundationCollectionUri': 'https://dev.azure.com/example',
            'System.TeamProject': 'project', 'Agent.TempDirectory': directory
        })[name];
        lib.getEndpointAuthorizationParameter = () => 'job-token';
        lib.getSecureFileName = () => 'certificate.pfx';
        lib.getSecureFileTicket = () => 'ticket';
        const calls = [];
        class WebApi {
            async getTaskAgentApi() {
                return { downloadSecureFile: async (...args) => { calls.push(args); return stream; } };
            }
        }
        const mocks = {
            'azure-pipelines-task-lib/task': lib,
            'azure-devops-node-api/WebApi': { WebApi, getPersonalAccessTokenHandler: () => ({}) }
        };
        if (fsMock) mocks.fs = fsMock;
        const { SecureFileDownloader } = loadTask('securefiledownloader', mocks).exports;
        return { helper: new SecureFileDownloader(), calls, lib };
    }

    it('downloads all bytes with the job ticket and deletes the PFX', async () => {
        const { helper, calls } = downloader(Readable.from(['certificate', '-contents']));
        const target = await helper.downloadSecureFile('id');
        assert.equal(fs.readFileSync(target, 'utf8'), 'certificate-contents');
        assert.deepEqual(calls[0], ['project', 'id', 'ticket', false]);
        helper.deleteSecureFile('id');
        assert.equal(fs.existsSync(target), false);
    });

    it('rejects an HTTP error status without writing the PFX', async () => {
        const response = Object.assign(Readable.from(['<html>Unauthorized</html>']), { statusCode: 401, statusMessage: 'Unauthorized' });
        const { helper } = downloader(response);
        await assert.rejects(helper.downloadSecureFile('id'), /HTTP 401 Unauthorized/);
        assert.deepEqual(fs.readdirSync(directory), []);
    });

    it('gives concurrent instances distinct certificate paths', () => {
        const first = downloader(Readable.from([])).helper.getSecureFileTempDownloadPath('id');
        const second = downloader(Readable.from([])).helper.getSecureFileTempDownloadPath('id');
        assert.notEqual(first, second);
        assert.equal(path.dirname(first), directory);
    });

    it('matches exactly the test-bed EXE and DLL with the production task library', () => {
        for (const name of ['DevOpsPipelineTest.exe', 'DevOpsPipelineTest.dll', 'Other.dll', 'DevOpsPipelineTest.pdb']) {
            fs.writeFileSync(path.join(directory, name), 'test output');
        }
        const lib = require('azure-pipelines-task-lib/task');
        const matches = lib.findMatch(directory, path.join(directory, 'DevOpsPipelineTest.@(exe|dll)'));
        assert.deepEqual(matches.map(file => path.basename(file)).sort(), ['DevOpsPipelineTest.dll', 'DevOpsPipelineTest.exe']);
    });

    it('rejects a source-stream error without hanging', async () => {
        const source = new Readable({ read() { this.destroy(new Error('source failed')); } });
        const { helper } = downloader(source);
        await assert.rejects(helper.downloadSecureFile('id'), /source failed/);
    });

    it('rejects a destination-stream error without hanging', async () => {
        const { helper } = downloader(Readable.from(['data']), {
            createWriteStream: () => new Writable({ write(chunk, encoding, callback) { callback(new Error('disk full')); } })
        });
        await assert.rejects(helper.downloadSecureFile('id'), /disk full/);
    });

    it('rejects missing secure-file authorization', async () => {
        const { helper, lib, calls } = downloader(Readable.from([]));
        lib.getSecureFileTicket = () => undefined;
        await assert.rejects(helper.downloadSecureFile('id'), /authorization ticket/);
        assert.equal(calls.length, 0);
    });
});
