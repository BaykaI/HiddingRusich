const {storeBytes}=require('./project-files.cjs');

// Only bounded, inline raster data. Do not fetch links from tool output.
function extension(type,data){
  if(type==='image/png' && data.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'png';
  if(type==='image/jpeg' && data[0]===255 && data[1]===216 && data[2]===255)return 'jpg';
  if(type==='image/gif' && /^GIF8[79]a$/.test(data.subarray(0,6).toString('ascii')))return 'gif';
  if(type==='image/webp' && data.toString('ascii',0,4)==='RIFF' && data.toString('ascii',8,12)==='WEBP')return 'webp';
}
async function saveImages(root,blocks){
  const refs=[];
  if(!Array.isArray(blocks))return refs;
  let budget=10*1024*1024;
  for(const block of blocks){
    if(block?.type!=='image')continue;
    const source=block.source || block;
    if(source.type!=='base64' && source!==block)continue;
    if(typeof source.data!=='string' || source.data.length>Math.ceil(budget/3)*4)continue;
    const bytes=Buffer.from(source.data,'base64');
    if(bytes.length>budget || !bytes.length)continue;
    const ext=extension(source.media_type || source.mimeType,bytes);
    if(!ext)continue;
    budget-=bytes.length;
    refs.push(await storeBytes(root,'image-'+(refs.length+1)+'.'+ext,bytes));
    if(refs.length===8)break;
  }
  return refs;
}
module.exports={saveImages};
