// Experimental read-only tool core. Not yet native-handle hardened against TOCTOU; do not enable as production security boundary.
import fs from 'node:fs';
import path from 'node:path';
import { inspectExisting, PathPolicyError, SENSITIVE_SEGMENTS, DEFAULT_MAX_FILE, DEFAULT_ALLOWED_EXTENSIONS } from './path-policy.mjs';
import { readVerified } from './verified-read.mjs';
const deny=(code)=>{throw new PathPolicyError(code);};
export function readFile(root, rel, opts={}) {
  // Hardened: verified handle identity + hardlink refusal + post-read stability check.
  return readVerified(root, rel, { allowedExtensions: opts.allowedExtensions ?? DEFAULT_ALLOWED_EXTENSIONS, maxFileBytes: opts.maxFileBytes ?? DEFAULT_MAX_FILE });
}
export function listDir(root, rel, opts={}) {
  const { physical, stat, root: canonicalRoot } = inspectExisting(root, rel, { isDirectory: true, maxFileBytes: opts.maxFileBytes ?? DEFAULT_MAX_FILE });
  if (!stat.isDirectory()) deny('NOT_DIRECTORY');
  let before,entries,after;
  try {
    before=fs.statSync(physical,{bigint:true});
    entries=fs.readdirSync(physical,{withFileTypes:true});
    after=fs.statSync(physical,{bigint:true});
  } catch { deny('DIRECTORY_ENUMERATION_FAILED'); }
  if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs) deny('DIRECTORY_CHANGED_DURING_ENUMERATION');
  return entries.map((e)=>{
    if(SENSITIVE_SEGMENTS.has(e.name.toLowerCase())) return 'restricted-entry';
    const full=path.join(physical,e.name); let kind=e.isDirectory()?'dir':e.isFile()?'file':'other';
    try{const rp=fs.realpathSync.native(full);const c=rp.toLowerCase(),r=canonicalRoot.toLowerCase();if(!(c===r||c.startsWith(r+path.sep)))kind='outside-link';}catch{kind='link-or-unreadable';}
    return `${kind} ${e.name}`;
  }).sort().join('\n');
}
function walk(dir, canonicalRoot, out, budget) {
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
    if(out.length>=budget.maxFiles) deny('RESOURCE_LIMIT_FILES');
    if(Date.now()-budget.started>budget.maxMs) deny('RESOURCE_LIMIT_TIME');
    const full=path.join(dir,e.name);let st;try{st=fs.lstatSync(full);}catch{continue;}if(st.isSymbolicLink())continue;
    let rp;try{rp=fs.realpathSync.native(full);}catch{continue;}
    if(!contained(rp,canonicalRoot))continue;
    if(st.isDirectory())walk(rp,canonicalRoot,out,budget);else if(st.isFile())out.push({physical:rp,size:st.size});
  }
}
function contained(p,root){const c=path.resolve(p).replace(/[\\/]+$/,'').toLowerCase(),r=path.resolve(root).replace(/[\\/]+$/,'').toLowerCase();return c===r||c.startsWith(r+path.sep);}
export function grepLiteral(root, rel, pattern, opts={}) {
  if(typeof pattern!=='string'||!pattern||pattern.length>128) deny('INVALID_PATTERN');
  const budget={maxFiles:opts.maxFiles??100,maxBytes:opts.maxBytes??262144,maxMs:opts.maxMs??750,started:Date.now()};
  const { physical, stat, root: canonicalRoot }=inspectExisting(root,rel??'.',{isDirectory:true,allowedExtensions:opts.allowedExtensions??DEFAULT_ALLOWED_EXTENSIONS});
  if(!stat.isDirectory()) deny('NOT_DIRECTORY');
  const files=[];walk(physical,canonicalRoot,files,budget);
  let total=0,matches=0;
  for(const f of files){
    if(Date.now()-budget.started>budget.maxMs) deny('RESOURCE_LIMIT_TIME');
    const relname=path.relative(canonicalRoot,f.physical);const parts=relname.split(/[\\/]+/).filter(Boolean);
    if(parts.some(p=>SENSITIVE_SEGMENTS.has(p.toLowerCase())))continue;
    const ext=path.extname(f.physical).toLowerCase();if(!(opts.allowedExtensions??DEFAULT_ALLOWED_EXTENSIONS).has(ext))continue;
    total+=f.size;if(total>budget.maxBytes)deny('RESOURCE_LIMIT_BYTES');
    let text;
    try {
      text=readVerified(root,relname,{allowedExtensions:opts.allowedExtensions??DEFAULT_ALLOWED_EXTENSIONS,maxFileBytes:opts.maxFileBytes??DEFAULT_MAX_FILE});
    } catch(e) {
      if(e instanceof PathPolicyError||e?.name==='VerifiedReadError') {
        if(['BINARY_REFUSED','FILE_TOO_LARGE','HARDLINK_NOT_ALLOWED'].includes(e.code))continue;
      }
      throw e;
    }
    for(const rawLine of text.split(/\r?\n/)){const line=rawLine.length>4096?rawLine.slice(0,4096):rawLine;if(line.includes(pattern)){matches++;if(matches>50)deny('RESOURCE_LIMIT_MATCHES');}}
  }
  return matches;
}
