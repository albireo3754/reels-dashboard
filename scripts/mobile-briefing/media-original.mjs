// Reads one registered byte range for the site's original-file queue. The read runs in its own
// process so a stalled iCloud open never holds the heartbeat or the metadata sync.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const execute = promisify(execFile);
const readerPath = fileURLToPath(new URL('./read-object.mjs', import.meta.url));
export const MAX_RANGE_BYTES = 2 * 1024 * 1024;
export const READ_TIMEOUT_MS = 8_000;
// Failures the site understands about the file itself.
const sourceErrors = new Set(['SOURCE_CHANGED', 'SOURCE_UNAVAILABLE', 'NOT_LOCAL']);

// read-object.mjs prints its own failure code on stderr; anything else is a local read failure.
export function originalReadError(error) {
  const stderr = Buffer.isBuffer(error?.stderr) ? error.stderr.toString('utf8') : String(error?.stderr ?? '');
  const code = stderr.split('\n').map(line => line.trim()).filter(Boolean).pop();
  if (sourceErrors.has(code)) return code;
  if (code === 'INVALID_RANGE') return 'SOURCE_CHANGED';
  // A killed read is a stalled open (locked Mac, sleeping disk), not a missing file.
  if (error?.killed === true || error?.signal === 'SIGKILL') return 'READ_TIMEOUT';
  return 'SOURCE_UNAVAILABLE';
}

export function createOriginalReader({registry, exec = execute, script = readerPath, node = process.execPath}) {
  return async function read(job) {
    if (typeof job?.object_key !== 'string' || !job.object_key ||
        typeof job?.etag !== 'string' || !job.etag) {
      throw new Error('SOURCE_UNAVAILABLE');
    }
    const length = job.range_end - job.range_start + 1;
    if (!Number.isSafeInteger(job.range_start) || !Number.isSafeInteger(job.range_end) ||
        length < 1 || length > MAX_RANGE_BYTES) {
      throw new Error('SOURCE_UNAVAILABLE');
    }
    const result = await exec(node, [
      script, registry, job.object_key, String(job.range_start), String(job.range_end), job.etag,
    ], {
      encoding: 'buffer', timeout: READ_TIMEOUT_MS, killSignal: 'SIGKILL',
      maxBuffer: MAX_RANGE_BYTES + 64 * 1024,
    });
    return result.stdout;
  };
}
