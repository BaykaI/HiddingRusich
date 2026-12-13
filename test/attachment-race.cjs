// node test/attachment-race.cjs · only a temporary attachment store
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {storeBytes,storage}=require('../project-files.cjs');

test('a concurrent preview may keep an identical terminal image open during import',async t=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-attachment-'));
  t.after(()=>fs.rm(profile,{recursive:true,force:true}));
  const bytes=Buffer.from('fixture');
  const save=()=>storeBytes(profile,'image-1.png',bytes);
  const ref=await save(),dest=storage(profile,ref);
  for(const copy of await Promise.all(Array.from({length:8},save)))assert.deepEqual(copy,ref);
  const locked=Object.assign(new Error('File in use'),{code:'EPERM'});
  t.mock.method(fs,'rename',async()=>{throw locked;});
  assert.deepEqual(await save(),ref);
  await fs.writeFile(dest,'changed');
  await assert.rejects(save(),locked);
  assert.equal(await fs.readFile(dest,'utf8'),'changed');
  await fs.unlink(dest);
  await assert.rejects(save(),locked);
  assert.deepEqual(await fs.readdir(path.dirname(dest)),[]);
});
