const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const buildRoot = path.join(root, '_build');
const taskRoot = path.join(buildRoot, 'task');
const packagesRoot = path.join(root, '_packages');
const pkg = require('../package.json');

fs.rmSync(buildRoot, { recursive: true, force: true });
fs.mkdirSync(taskRoot, { recursive: true });
fs.mkdirSync(packagesRoot, { recursive: true });
for (const name of ['README.md', 'LICENSE', 'images', 'vss-extension.json']) {
    fs.cpSync(path.join(root, name), path.join(buildRoot, name), { recursive: true });
}
for (const name of fs.readdirSync(path.join(root, 'task'))) {
    if (!name.endsWith('.ts') && !name.endsWith('.map')) {
        fs.copyFileSync(path.join(root, 'task', name), path.join(taskRoot, name));
    }
}
for (const name of ['package.json', 'package-lock.json']) {
    fs.copyFileSync(path.join(root, name), path.join(taskRoot, name));
}

execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--omit=dev', '--ignore-scripts'], {
    cwd: taskRoot,
    stdio: 'inherit'
});

const extensionPath = path.join(buildRoot, 'vss-extension.json');
const extension = JSON.parse(fs.readFileSync(extensionPath, 'utf8'));
extension.version = pkg.version;
fs.writeFileSync(extensionPath, JSON.stringify(extension, null, 4));
const taskPath = path.join(taskRoot, 'task.json');
const task = JSON.parse(fs.readFileSync(taskPath, 'utf8'));
const [Major, Minor, Patch] = pkg.version.split('.').map(Number);
task.version = { Major, Minor, Patch };
fs.writeFileSync(taskPath, JSON.stringify(task, null, 4));

execFileSync(process.execPath, [
    require.resolve('tfx-cli/_build/tfx-cli.js'),
    'extension', 'create', '--root', buildRoot, '--output-path', packagesRoot,
    ...process.argv.slice(2)
], { cwd: root, stdio: 'inherit' });