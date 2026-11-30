import {execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {getKaiaFrames} from './pages-radar-kaia.mjs';

const run = promisify(execFile);
const prepare = fileURLToPath(new URL('./pages-radar-mesh.py', import.meta.url));

export async function publishMesh(directory) {
  let scratch;
  try {
    const [frame] = await getKaiaFrames(Date.now(), 'VOL');
    if (!frame || Date.now() - frame.stamp > 30 * 60_000) throw Error('No fresh Sürgavere volume');
    const response = await fetch(frame.sourceUrl, {redirect:'error', signal:AbortSignal.timeout(22_000)});
    const limit = 45 * 1024 * 1024;
    if (!response.ok || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw Error(`Invalid KAIA volume response: HTTP ${response.status}`);
    }
    const body = await response.arrayBuffer();
    if (!body.byteLength || body.byteLength > limit) throw Error('Invalid KAIA volume size');
    scratch = await mkdtemp(join(tmpdir(), 'hail-mesh-'));
    const source = join(scratch, 'volume.h5');
    await writeFile(source, Buffer.from(body));
    await run('/usr/bin/python3', [prepare, source, directory, frame.observedAt], {timeout:20_000});
    console.log(`MESH: published calibrated Sürgavere volume ${frame.observedAt}`);
  } catch (error) {
    await writeFile(join(directory, 'mesh.json'), '{}\n');
    console.warn(`MESH unavailable: ${error.message}`);
  } finally {
    if (scratch) await rm(scratch, {recursive:true, force:true});
  }
}
