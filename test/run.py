"""Exercise the official RC1 tool and adapter in a disposable Cordis context."""
import argparse
import json
import os
from pathlib import Path
import struct
import subprocess
import tarfile
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = 'dsh-lark-file-405'
SCOPE = '@deepseek-ai'
RC = '0.4.0-rc.1'


def link_modules(source, target):
    """Resolve the profile first, then fill missing peers from the host."""
    for scope in ('', SCOPE):
        for item in (source / scope).iterdir():
            out = target / scope / item.name
            if item.name.startswith('.') or item.name in (SCOPE, PLUGIN):
                continue
            if not out.is_symlink() and not out.exists():
                out.symlink_to(item)


def desktop_peers(resources, vendor):
    """Read the JS and manifests of required peers from the installed Desktop."""
    with (resources / 'app.asar').open('rb') as archive:
        _, offset, _, length = struct.unpack('<4I', archive.read(16))
        tree = json.loads(archive.read(length))
        for part in ('dsh', 'node_modules', SCOPE):
            tree = tree['files'][part]

        def copy_files(entries, dest):
            for name, info in entries.items():
                if name in ('', '.', '..') or '/' in name or '\\' in name:
                    raise ValueError('Unexpected archive entry')
                if 'files' in info:
                    if name != 'types':
                        copy_files(info['files'], dest / name)
                elif name.endswith(('.js', '.mjs', '.json')) and 'offset' in info:
                    dest.mkdir(parents=True, exist_ok=True)
                    archive.seek(8 + offset + int(info['offset']))
                    (dest / name).write_bytes(archive.read(info['size']))

        peers = ('dsh-tools dsh-tool-registry-native dsh-attachment dsh-error '
                 'dsh-session dsh-llm dsh-util-crypto dsh-timeout dsh-storage-domain '
                 'dsh-storage dsh-fs dsh-scope cordis-plugin-loader')
        for dep in peers.split():
            if not (vendor / dep).is_symlink():
                copy_files(tree['files'][dep]['files'], vendor / dep)


def stage_plugin(dest, args):
    if args.installed:
        dest.symlink_to(args.profile_modules / PLUGIN)
    elif args.tarball:
        dest.mkdir()
        with tarfile.open(args.tarball, 'r:gz') as archive:
            for name in ('package.json', 'index.js', 'cordis.patch.yml'):
                member = archive.getmember('package/' + name)
                if not member.isfile():
                    raise ValueError(name)
                (dest / name).write_bytes(archive.extractfile(member).read())
    else:
        dest.symlink_to(ROOT)
    for name in ('package.json', 'index.js', 'cordis.patch.yml'):
        if (dest / name).read_bytes() != (ROOT / name).read_bytes():
            raise ValueError(f'Plugin differs from source: {name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile-modules', type=Path,
                        default=Path.home() / '.dsh/profiles/desktop/node_modules')
    parser.add_argument('--host-modules', type=Path, help='Web host node_modules')
    parser.add_argument('--resources', type=Path,
                        default=Path('/Applications/DeepSeek Harness.app/Contents/Resources'))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--installed', action='store_true')
    mode.add_argument('--tarball', type=Path)
    args = parser.parse_args()
    args.profile_modules = args.profile_modules.resolve()
    paths = [args.profile_modules]
    if args.host_modules:
        host = args.host_modules.resolve()
        paths.append(host)
        version = json.loads((host / SCOPE / 'dsh/package.json').read_text())['version']
        node = 'node'
    else:
        runtime = args.resources / 'runtime/primary-runtime'
        version = json.loads((runtime / 'runtime.json').read_text())['desktopVersion']
        node = runtime / 'dependencies/node/bin/node'
    im = args.profile_modules / SCOPE / 'dsh-im/package.json'
    if version != RC or json.loads(im.read_text())['version'] != RC:
        raise SystemExit('Expected DSH and IM 0.4.0-rc.1')

    with TemporaryDirectory(dir=ROOT, prefix='.offline-') as tmp:
        work = Path(tmp)
        modules = work / 'node_modules'
        (modules / SCOPE).mkdir(parents=True)
        (work / 'package.json').write_text('{"name":"offline-check","private":true,"type":"module"}')
        for source in paths:
            link_modules(source, modules)
        if not args.host_modules:
            desktop_peers(args.resources, modules / SCOPE)
        stage_plugin(modules / PLUGIN, args)
        if not (args.installed or args.tarball):
            paths.append(ROOT)
        (work / 'check.mjs').write_bytes((ROOT / 'test/check.mjs').read_bytes())
        (work / '离线 sample.pdf').write_bytes(b'%PDF-1.4\n%offline fixture\n%%EOF\n')
        # The adapter routes by element type and forwards opaque bytes.
        for ext in ('png', 'jpg', 'opus', 'mp4'):
            (work / f'sample.{ext}').write_bytes(b'fixture\0' + ext.encode())
        print('DSH', version, 'verified', 'installed' if args.installed else
              'tarball' if args.tarball else 'source', flush=True)
        allow = [f'--allow-fs-read={p}' for p in [work, *paths]]
        subprocess.run([node, '--permission', *allow, '--preserve-symlinks', 'check.mjs'],
                       cwd=work, env={'HOME': tmp, 'TMPDIR': tmp, 'PATH': os.environ['PATH']},
                       check=True)


if __name__ == '__main__':
    main()
