import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const nodeExe = process.execPath;
const outExe = path.join(dist, 'Chatterbox.exe');
const icon = path.join(dist, 'chatterbox.ico');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status ?? r.signal})`);
}

fs.mkdirSync(dist, { recursive: true });
run('npx.cmd', ['--yes', 'esbuild@0.25.0', 'server.js', '--bundle', '--platform=node', '--format=cjs', '--outfile=dist/chatterbox.bundle.cjs', '--external:node:*'], { cwd: root, shell: true });
run(nodeExe, ['--experimental-sea-config', 'sea-config.json'], { cwd: root });
fs.copyFileSync(nodeExe, outExe);
run('npx.cmd', ['--yes', 'postject@1.0.0-alpha.6', outExe, 'NODE_SEA_BLOB', 'dist/sea-prep.blob', '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], { cwd: root, shell: true });

const hadNodeModules = fs.existsSync(path.join(root, 'node_modules'));
const hadPackageLock = fs.existsSync(path.join(root, 'package-lock.json'));
const reseditDir = path.join(root, 'node_modules', 'resedit');
try {
  run('npm.cmd', ['install', '--no-save', '--silent', 'resedit@2.0.3'], { cwd: root, stdio: 'inherit', shell: true });
  const RE = await import(pathToFileURL(path.join(root, 'node_modules/resedit/dist/index.js')).href);
  const { NtExecutable, NtExecutableResource, Resource, Data } = RE;
  const exeData = fs.readFileSync(outExe);
  const iconFile = Data.IconFile.from(fs.readFileSync(icon));
  const nt = NtExecutable.from(exeData, { ignoreCert: true });
  const res = NtExecutableResource.from(nt);
  const viList = Resource.VersionInfo.fromEntries(res.entries);
  if (viList[0]) {
    viList[0].setStringValues({ lang: 1033, codepage: 1200 }, { FileDescription: 'Chatterbox', ProductName: 'Chatterbox', OriginalFilename: 'Chatterbox.exe', InternalName: 'Chatterbox', CompanyName: 'Chatterbox' });
    viList[0].outputToResourceEntries(res.entries);
  }
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups[0]?.id ?? 1, groups[0]?.lang ?? 1033, iconFile.icons.map(item => item.data));
  res.outputResource(nt); nt.security = [];
  fs.writeFileSync(outExe, Buffer.from(nt.generate()));
  console.log('Icon applied.');
} finally {
  // Only clean up temp resedit install; never delete pre-existing project deps/lockfile.
  if (!hadNodeModules) fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
  else fs.rmSync(reseditDir, { recursive: true, force: true });
  if (!hadPackageLock) fs.rmSync(path.join(root, 'package-lock.json'), { force: true });
}
console.log(`Built ${outExe}`);
