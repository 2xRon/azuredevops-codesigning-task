const path = require('node:path');
const assert = require('node:assert/strict');
const { MockTestRunner } = require('azure-pipelines-task-lib/mock-test');

describe('CodeSigning Azure DevOps Extension', function () {
    this.timeout(20000);
    const scenarios = [
        { fixture: 'L0CodeSigningSingleFile', tools: 1, errors: 0 },
        { fixture: 'L0CodeSigningMultipleFiles', tools: 6, errors: 0 },
        { fixture: 'L0CodeSigningWithCustomSignToolPath', tools: 1, errors: 0 },
        { fixture: 'L0CodeSigningWithLatestVersionInstalled', tools: 1, errors: 0 },
        { fixture: 'L0CodeSigningShouldFailWithNonExistingCustomSignToolPath', tools: 0, errors: 1 },
        { fixture: 'L0CodeSigningShouldFailWithCustomSignToolPathDifferentThanSignToolExe', tools: 0, errors: 1 },
        { fixture: 'L0CodeSigningNoMatchingFileInput', tools: 0, errors: 1 }
    ];
    for (const scenario of scenarios) {
        it(scenario.fixture, async () => {
            const runner = new MockTestRunner(path.join(__dirname, `${scenario.fixture}.js`));
            runner.nodePath = process.execPath;
            await runner.runAsync();
            assert.equal(runner.invokedToolCount, scenario.tools, runner.stdout + runner.stderr);
            assert.equal(runner.succeeded, scenario.errors === 0, runner.stdout + runner.stderr);
            assert.equal(runner.warningIssues.length, 0, runner.stdout);
            assert.equal(runner.errorIssues.length, scenario.errors, runner.stdout);
            if (scenario.fixture === 'L0CodeSigningShouldFailWithNonExistingCustomSignToolPath') {
                assert.equal(runner.errorIssues[0], `There is no signtool available at ${path.join(__dirname, 'customSignToolPath', 'signtool.exe')}`);
            }
            if (scenario.fixture === 'L0CodeSigningShouldFailWithCustomSignToolPathDifferentThanSignToolExe') {
                assert.equal(runner.errorIssues[0], `The path ${path.join(__dirname, 'test-files', 'TestCertificate.pfx')} is invalid. Please use only valid files (signtool.exe).`);
            }
        });
    }
});