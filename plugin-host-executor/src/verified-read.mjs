// Userland handle-identity hardened read PoC. Node win32 lacks O_NOFOLLOW; this is not a full kernel reparse-point barrier.
import fs from 'node:fs';
import { inspectExisting, PathPolicyError } from './path-policy.mjs';
export class VerifiedReadError extends Error { constructor(code) { super('VERIFIED_READ_DENIED ' + code); this.name='VerifiedReadError'; this.code=code; } }
const deny=(code)=>{throw new VerifiedReadError(code);};
function sameId(a,b){return a.dev===b.dev&&a.ino===b.ino;}
export function readVerified(root, rel, opts={}) {
  const maxBytes=opts.maxFileBytes??65536;
  const {physical}=inspectExisting(root,rel,opts);
  let expected;
  try { expected=fs.statSync(physical,{bigint:true}); if(!expected.isFile())deny('NOT_REGULAR_FILE'); if(expected.nlink>1n)deny('HARDLINK_NOT_ALLOWED'); if(expected.size>BigInt(maxBytes))deny('FILE_TOO_LARGE'); } catch(e){if(e instanceof VerifiedReadError||e instanceof PathPolicyError)throw e;deny('EXPECTED_STAT_FAILED');}
  // Deterministic test hook only; production callers must not supply it.
  if(typeof opts.onBeforeOpen==='function')opts.onBeforeOpen(physical);
  let fd;
  try { fd=fs.openSync(physical,fs.constants.O_RDONLY); } catch { deny('OPEN_FAILED'); }
  try {
    const h=fs.fstatSync(fd,{bigint:true});
    if(!h.isFile())deny('NOT_REGULAR_FILE');
    if(!sameId(h,expected))deny('FILE_IDENTITY_CHANGED');
    if(h.nlink>1n)deny('HARDLINK_NOT_ALLOWED');
    if(h.size>BigInt(maxBytes))deny('FILE_TOO_LARGE');
    const buf=Buffer.alloc(maxBytes+1); let total=0;
    for(;;){const n=fs.readSync(fd,buf,total,Math.min(8192,buf.length-total),null);if(n===0)break;total+=n;if(total>maxBytes)deny('FILE_TOO_LARGE');if(total===buf.length)break;}
    const after=fs.fstatSync(fd,{bigint:true});
    if(!sameId(after,h)||after.size!==h.size||after.mtimeNs!==h.mtimeNs)deny('FILE_CHANGED_DURING_READ');
    const data=buf.subarray(0,total); if(data.includes(0))deny('BINARY_REFUSED');
    return data.toString('utf8');
  } catch(e){ if(e instanceof VerifiedReadError||e instanceof PathPolicyError)throw e; deny('READ_FAILED'); } finally { try{fs.closeSync(fd);}catch{} }
}
