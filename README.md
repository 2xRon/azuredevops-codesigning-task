# Code Signing task

Build task for Azure DevOps that gives the user the ability to codesign assemblies and applications.

## Node 24 fork (version 3)

This MIT-licensed fork preserves Stefan Kert's secure-file inputs and signing
options while migrating the task's signing step and post-job cleanup to the
`Node24` handler.
It requires a **Windows agent version 4.265.1 or newer** with the Node 24 runner.
Installing Node with `UseNode` does not upgrade an older agent's task runner.
There are no Node 6/10/16/20 fallback handlers.

The fork uses a new task ID and YAML name, `codesigningmodern@3`, and a private
extension ID, `codesigning-modern`, so it can coexist with the upstream extension.
The default publisher, `local-codesigning`, is a packaging placeholder, not an
existing publisher account. Override it with your own publisher ID when creating
a package. This repository does not publish automatically.

### Build, test, and package

Use Node.js 24 LTS and run from the repository root:

```powershell
npm ci --ignore-scripts
npm test
npm run package -- --publisher YOUR_PUBLISHER_ID
```

The package command stages compiled task scripts and **locked production
dependencies** in `_build`, then writes a VSIX to `_packages`. It does not mutate
the source manifest versions. Increase `package.json`'s version before publishing
an update. Package creation requires neither credentials nor network access to
Azure DevOps, but restoring dependencies requires access to npm.
Patched development-only dependency overrides cover transitive glob matching,
diff rendering, and serialization advisories in Mocha and tfx-cli. The task
runtime retains its own supported matching library; both tests and packaging
are validated with these overrides.

On Azure DevOps Server, upload the VSIX straight to the server under
**Collection settings > Extensions > Browse local extensions > Manage extensions >
Upload extension**, then install it into the collection. Nothing is sent to the
Visual Studio Marketplace. For a test-bed-only direct task upload, run
`installTask.ps1` with `-organizationUrl https://<server>/<collection> -artifactPath .\_build\task`
after setting `AZURE_DEVOPS_EXT_PAT` to a secret token with task-management permissions.
The upload script uses the locally locked `tfx-cli`, not a global legacy install.

### Pipeline usage

Upload the PFX with its private key to **Pipelines > Library > Secure files** and
authorize your pipeline. Define `codeSigningPassword` as a secret variable.

```yaml
- task: codesigningmodern@3
  inputs:
    secureFileId: 'code-signing.pfx'
    signCertPassword: '$(codeSigningPassword)'
    files: '$(Build.ArtifactStagingDirectory)\signed\DevOpsPipelineTest.@(exe|dll)'
    timeServer: 'http://timestamp.digicert.com'
    hashingAlgorithm: 'SHA256'
    timestampProtocol: 'rfc3161'
    signToolLocationMethod: 'builtin'
```

Single and newline-separated file patterns are supported. A line that names an
existing file is used as-is, even if it contains characters such as `[` or `]`.
Any other line without wildcards must match a file, or the task fails rather than
skipping it. `timestampProtocol` defaults to `rfc3161` (`/tr` with a SHA256
timestamp digest, `/td`); choose `authenticode` for the legacy `/t` protocol.
The bundled upstream SignTool
is retained for compatibility; choose `latest` or a custom path to use a newer
Windows SDK SignTool. SDK versions are compared numerically, preferring x64 and
falling back to x86 in the newest installed version.

The signing step downloads the PFX only after it has found the files to sign,
using the job access token and secure-file ticket, to an instance-specific
temporary path. It deletes the PFX as soon as signing finishes, whether or not
signing succeeded, so the certificate is not on disk while the rest of the build
runs. A download that returns an HTTP error fails the task without writing
anything, and stream errors fail the task instead of hanging. The post-job
deletes the PFX again if the step was stopped before it could; failure to remove
it fails the task rather than issuing only a warning. Passwords are registered
for masking, and a SignTool failure fails the task, naming the file.

### Tests

`npm test` runs offline mock/lifecycle tests on the current Node 24 process and
writes `TEST-RESULTS.xml`. It does not require Azure DevOps credentials or modify
the checked-in binary fixtures.

`npm run test:integration` runs the built task with the bundled SignTool on
Windows, against temporary copies of the DLL, EXE and MSI fixtures. It creates a
temporary self-signed code-signing certificate, exports it to a temporary PFX and
removes it from the `CurrentUser\My` store straight away; the PFX is deleted when
the tests finish. Windows does not trust that certificate, so the tests check that
each file is signed by it, that the signature matches the file and that it has a
timestamp, rather than full chain trust. Signing contacts the timestamp server,
`http://timestamp.digicert.com` unless `CODESIGN_TEST_TIMESERVER` is set, which
receives only a hash. The Appx and MSIX fixtures are not covered, because their
publisher must match the certificate subject.

## Usage

Add a new task, select **Code Signing (Node 24)** from the **Utility** category and configure it as needed.

![Code Signing parameters](images/usage-parameters.png)

Parameters include:

- **Secure File**: The certificate that was uploaded to `Secure Files` to be used to sign the given files. ([Using Secure Files in Azure DevOps](https://docs.microsoft.com/en-us/azure/devops/pipelines/library/secure-files?view=azure-devops&viewFallbackFrom=vsts)).
- **Secure File Password**: The password for the provided certificate. Use a new variable with its lock enabled on the Variables tab to encrypt this value.
- **File(s) to Sign**: Relative path from the repo root to the file(s) you want to sign. You can use wildcards to specify multiple files ([more information](https://docs.microsoft.com/en-us/azure/devops/pipelines/tasks/file-matching-patterns?view=azure-devops)). For example, **/bin/*.dll for all .DLL files in the 'bin' subfolder.
- **Timestamp Server Url**: Absolute Url of the timestamp server to use. Default: http://timestamp.digicert.com
- **Timestamp protocol**: `rfc3161` (default) for SHA256 timestamps, or `authenticode` for the legacy protocol.
- **Hashing Algorithm**: The file digest algorithm to use for creating file signatures (i.e. SHA256 or SHA1). Default: SHA256
- **Select signtool.exe**: Option to select signtool to use for signing
    - Built-In: This is the default option. It uses the signtool.exe that comes along with the task
    - Custom Path: With this option you can define a custom path that the task will use to sign your files. IMPORTANT: the custompath has to end with `signtool.exe`
    - Latest version installed: This option uses the latest installed version on the current system. This only works on machines that have the Windows 10 SDK installed. The base path that is used for getting the signtool is `C:\Program Files (x86)\Windows Kits\10\bin`. The task grabs the latest installed version and tries to use the `x64` version of the .exe. If it is not available it uses `x86`. If the `x86` signtool is not available the task fails. If this is the case please check if the Windows 10 SDK is installed on your build agent. 
- **Description**: A description to add to the file being signed

## Supported filetypes

The following filetypes are tested and supported:

- .dll, .exe
- .appxbundle
- .appx
- .msi
- .msixbundle

## Release Notes

- 3.1.0 (fork)
  - No pre-job: the PFX is downloaded inside the signing step and deleted as soon as signing finishes. The post-job delete remains as a backup.
  - A secure-file download that returns an HTTP error fails instead of being saved as the PFX.
  - SignTool failures name the file being signed.
  - Exact paths are used literally and must exist; missing ones fail instead of being skipped.
  - `timestampProtocol` defaults to `rfc3161`.
  - Removed the donate and external build-status badges.
  - Real SignTool integration tests using a temporary self-signed certificate.
- 3.0.0 (fork)
  - Node 24-only handlers, Windows agent requirement, modern APIs and strict TypeScript.
  - Independent private extension and task identities, locked reproducible packaging.
  - Reliable secure-file streaming and cleanup, password masking, explicit signing errors.
  - Optional RFC3161 timestamping, multiline patterns, numeric SDK selection, offline tests.
- 1.0
  - Initial Release for Code Signing VSTS-Task.
- 1.1.0
  - Updated SignTool to use the latest version (10.0.17134.12) #3
  - Added fields for timestamp server & hashing algorithm #1 #2 (big thanks to @jbattermann)
  - Minor typo fixes
- 2.0.0
  - *Breaking Change*: Introduced wildcard support. To upgrade from 1.x you have to select the new version and use the filepath to sign files. For further information on how wildcards are supported check [this article](https://docs.microsoft.com/en-us/azure/devops/pipelines/tasks/file-matching-patterns?view=azure-devops) (Fixes #5)
  - Updated SignTool to use the latest version (10.0.17763.132). With this new version the extensions *.appx* and *.appxbundle* are now officially supported. See #8 and #9 for details (big thanks to @qmatteoq for updating the signtool and bringing this up)
  - The new version should work with release tasks as well (#4)
- 2.1.0
  - Added option to select signtool to use for signing (Built-in, custom path or latest installed)
  - Reduced file size (12MB -> 1MB)
- 2.1.1
  - Added description optional parameter
