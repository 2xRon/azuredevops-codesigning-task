const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const task = path.join(__dirname, '..', 'task', 'codesigning.js');
const stub = path.join(__dirname, 'integration-securefile-stub.cjs');
const fixtures = path.join(__dirname, 'test-files');
const timeServer = process.env.CODESIGN_TEST_TIMESERVER || 'http://timestamp.digicert.com';

function powershell(script, env = {}) {
    const childEnv = { ...process.env, ...env };
    // Inherited from a PowerShell 7 parent, it makes Windows PowerShell load PS7's Security module and fail.
    for (const key of Object.keys(childEnv).filter(key => key.toLowerCase() === 'psmodulepath')) {
        delete childEnv[key];
    }
    const result = spawnSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text',
        '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
    ], { env: childEnv, encoding: 'utf8' });
    if (result.status !== 0) {
        throw new Error(`PowerShell exited with ${result.status}: ${result.stderr}`);
    }
    return result.stdout.trim();
}

describe('SignTool integration', function () {
    this.timeout(180000);
    let directory;
    let pfx;
    let password;
    let thumbprint;

    before(function () {
        if (process.platform !== 'win32') {
            this.skip();
        }
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codesigning-integration-'));
        pfx = path.join(directory, 'test.pfx');
        password = crypto.randomBytes(24).toString('base64url');
        // The certificate leaves the store as soon as it is exported; only the temporary PFX keeps it.
        thumbprint = powershell(`
            $ErrorActionPreference = 'Stop'
            $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=codesigning-task integration test' -CertStoreLocation Cert:\\CurrentUser\\My -KeyExportPolicy Exportable -NotAfter (Get-Date).AddDays(1)
            try {
                Export-PfxCertificate -Cert $cert -FilePath $env:TEST_PFX -Password (ConvertTo-SecureString $env:TEST_PFX_PASSWORD -AsPlainText -Force) | Out-Null
                $cert.Thumbprint
            } finally {
                Remove-Item -LiteralPath "Cert:\\CurrentUser\\My\\$($cert.Thumbprint)" -DeleteKey
            }`, { TEST_PFX: pfx, TEST_PFX_PASSWORD: password });
        assert.match(thumbprint, /^[0-9A-F]{40}$/);
    });

    after(function () {
        if (directory) {
            fs.rmSync(directory, { recursive: true, force: true });
        }
        if (thumbprint) {
            powershell(`
                $path = "Cert:\\CurrentUser\\My\\${thumbprint}"
                if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -DeleteKey }`);
        }
    });

    function workspace(files) {
        const work = fs.mkdtempSync(path.join(directory, 'run-'));
        const copies = files.map(([fixture, relative]) => {
            const target = path.join(work, relative);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(fixtures, fixture), target);
            return target;
        });
        return { work, copies };
    }

    function runTask(work, files, inputs = {}) {
        const agentTemp = path.join(work, '_temp');
        fs.mkdirSync(agentTemp, { recursive: true });
        const result = spawnSync(process.execPath, ['--require', stub, task], {
            encoding: 'utf8',
            env: {
                ...process.env,
                INPUT_SECUREFILEID: 'test-certificate',
                INPUT_SIGNCERTPASSWORD: password,
                INPUT_TIMESERVER: timeServer,
                INPUT_HASHINGALGORITHM: 'SHA256',
                INPUT_FILES: files.join('\n'),
                INPUT_SIGNTOOLLOCATIONMETHOD: 'builtin',
                SYSTEM_DEFAULTWORKINGDIRECTORY: work,
                AGENT_TEMPDIRECTORY: agentTemp,
                AGENT_VERSION: '4.265.1',
                CODESIGN_TEST_PFX_SOURCE: pfx,
                ...inputs
            }
        });
        const output = `${result.stdout}${result.stderr}`;
        return { output, failed: output.includes('result=Failed'), certificate: path.join(agentTemp, 'certificate.pfx') };
    }

    function signatures(files) {
        const list = path.join(directory, `signatures-${crypto.randomUUID()}.txt`);
        fs.writeFileSync(list, files.join('\n'));
        const json = powershell(`
            $ErrorActionPreference = 'Stop'
            $results = @(Get-Content -LiteralPath $env:TEST_FILES | ForEach-Object {
                $s = Get-AuthenticodeSignature -LiteralPath $_
                [pscustomobject]@{
                    Status = [string]$s.Status
                    Signer = if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { '' }
                    Timestamped = $null -ne $s.TimeStamperCertificate
                }
            })
            ConvertTo-Json -InputObject $results -Compress`, { TEST_FILES: list });
        return JSON.parse(json);
    }

    function assertSignedByTestCertificate(files) {
        for (const [index, signature] of signatures(files).entries()) {
            assert.equal(signature.Signer, thumbprint, `${files[index]} signer`);
            assert.ok(!['NotSigned', 'HashMismatch'].includes(signature.Status), `${files[index]}: ${signature.Status}`);
            assert.equal(signature.Timestamped, true, `${files[index]} timestamp`);
        }
    }

    it('signs DLL, EXE and MSI copies with RFC 3161 timestamps by default, then deletes the PFX', () => {
        const { work, copies } = workspace([['dll/App.dll', 'App.dll'], ['exe/App.exe', 'App.exe'], ['msi/App.msi', 'App.msi']]);
        const run = runTask(work, copies);
        assert.equal(run.failed, false, run.output);
        assert.ok(run.output.includes(`/tr ${timeServer} /td SHA256`), run.output);
        assert.ok(run.output.includes('stub: download') && run.output.includes('stub: delete'), run.output);
        assert.equal(fs.existsSync(run.certificate), false);
        assertSignedByTestCertificate(copies);
    });

    it('signs an exact path whose folder name contains glob characters', () => {
        const { work, copies } = workspace([['dll/App.dll', path.join('lib[1]', 'App.dll')]]);
        const run = runTask(work, copies);
        assert.equal(run.failed, false, run.output);
        assertSignedByTestCertificate(copies);
    });

    it('fails with the file name on a wrong password and still deletes the PFX', () => {
        const { work, copies } = workspace([['dll/App.dll', 'App.dll']]);
        const run = runTask(work, copies, { INPUT_SIGNCERTPASSWORD: 'wrong-password' });
        assert.equal(run.failed, true, run.output);
        assert.ok(run.output.includes(`SignTool failed with exit code 1 for ${copies[0]}`), run.output);
        assert.equal(fs.existsSync(run.certificate), false);
        assert.notEqual(signatures(copies)[0].Signer, thumbprint);
    });

    it('fails on a missing exact path without downloading the certificate', () => {
        const { work } = workspace([]);
        const missing = path.join(work, 'Missing.dll');
        const run = runTask(work, [missing]);
        assert.equal(run.failed, true, run.output);
        assert.ok(run.output.includes(`File to sign was not found: ${missing}`), run.output);
        assert.equal(run.output.includes('stub: download'), false, run.output);
    });
});
