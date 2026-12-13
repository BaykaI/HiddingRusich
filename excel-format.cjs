// XLSX serials are floating local calendar values. UTC arithmetic avoids shifts
// when the Windows timezone or the browser profile's region changes.
const builtIn=new Map([
  [9,'0%'],[10,'0.00%'],[14,'dd.mm.yyyy'],[15,'dd mmm yyyy'],[16,'dd mmm'],[17,'mmm yyyy'],
  [18,'h:mm AM/PM'],[19,'h:mm:ss AM/PM'],[20,'hh:mm'],[21,'hh:mm:ss'],[22,'dd.mm.yyyy hh:mm'],
  [45,'mm:ss'],[46,'[h]:mm:ss'],[47,'mm:ss.0']
]);
const shortMonths='янв фев мар апр май июн июл авг сен окт ноя дек'.split(' ');
const months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');
const weekdays='воскресенье понедельник вторник среда четверг пятница суббота'.split(' ');
const pad=(n,width=2)=>String(n).padStart(width,'0');

function dateRenderer(pattern){
  const tokens=pattern.match(/"[^"]*"|\\.|AM\/PM|\[[hms]+\]|y+|m+|d+|h+|s+|[.,]0+|./gi) || [];
  const clock12=tokens.some(t=>/^AM\/PM$/i.test(t));
  const parts=tokens.map((t,i)=>{
    const code=t.toLowerCase(),width=t.length;
    if(t.startsWith('"'))return ()=>t.slice(1,-1);
    if(t.startsWith('\\'))return ()=>t.slice(1);
    if(code==='am/pm')return v=>v.h<12?'AM':'PM';
    if(code.startsWith('['))return v=>pad(Math.floor(v.total/({h:3600,m:60,s:1}[code[1]])),width-2);
    if(code[0]==='y')return v=>width<3?pad(v.y%100):pad(v.y,4);
    if(code[0]==='d')return v=>width===3?weekdays[v.day].slice(0,2):width>=4?weekdays[v.day]:pad(v.d,width);
    if(code[0]==='m'){
      const minutes=/^\[?h+\]?$/i.test(tokens[i-2]||'') || /^s+$/i.test(tokens[i+2]||'');
      if(minutes)return v=>pad(v.minutes,width);
      if(width>=3)return v=>width===3?shortMonths[v.m-1]:months[v.m-1];
      return v=>pad(v.m,width);
    }
    if(code[0]==='h')return v=>pad(clock12?(v.h%12 || 12):v.h,width);
    if(code[0]==='s')return v=>pad(v.s,width);
    if(/^[.,]0+/.test(code))return v=>','+pad(v.ms,3).slice(0,width-1);
    return ()=>t;
  });
  return (value,date1904)=>{
    if(value<0 || value>2958466)return null;
    const totalMs=Math.round(value*86400000);
    const serial=Math.floor(totalMs/86400000);
    // Excel's 1900 calendar includes the fictitious leap day at serial 60.
    const leap=!date1904 && serial===60;
    const epoch=date1904?Date.UTC(1904,0,1):Date.UTC(1899,11,31);
    const dt=new Date(epoch+totalMs-(!date1904 && serial>=60?86400000:0));
    if(dt.getUTCFullYear()>9999)return null;
    const v={y:dt.getUTCFullYear(),m:dt.getUTCMonth()+1,d:leap?29:dt.getUTCDate(),day:dt.getUTCDay(),
      h:dt.getUTCHours(),minutes:dt.getUTCMinutes(),s:dt.getUTCSeconds(),ms:dt.getUTCMilliseconds(),total:totalMs/1000};
    return parts.map(part=>part(v)).join('');
  };
}

function compile(section){
  // Ignore colours, regional hints and spacing instructions. Quoted and escaped
  // percent signs are literals and must not multiply a value by 100.
  if(!section || section.length>255)return;
  const pattern=section.replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g,t=>
    t[0]==='"' || t[0]==='\\' || /^\[[hms]+\]$/i.test(t)?t:'');
  const code=pattern.replace(/"[^"]*"|\\./g,'');
  if(code.includes('%')){
    const decimals=code.match(/[.,]([0#]+)\s*%/)?.[1] || '';
    const format=new Intl.NumberFormat('ru-RU',{useGrouping:false,
      minimumFractionDigits:Math.min(15,decimals.replace(/#+$/,'').length),
      maximumFractionDigits:Math.min(15,decimals.length)});
    return value=>{
      const percent=value*100;
      if(!Number.isFinite(percent))return null;
      return value<0 && code.includes('(')?'('+format.format(-percent)+'%)':format.format(percent)+'%';
    };
  }
  if(/[ymdhs]/i.test(code))return dateRenderer(pattern);
}

function numberFormatter(numFmts,cellXfs,date1904){
  const custom=new Map(numFmts.map(row=>[Number(row.attrs.numFmtId),row.attrs.formatCode]));
  const cache=new Map();
  return (cell,raw)=>{
    if(!raw || cell.attrs.t && cell.attrs.t!=='n')return raw;
    const style=cellXfs[Number(cell.attrs.s || 0)];
    if(!style || style.attrs.applyNumberFormat==='0')return raw;
    const id=Number(style.attrs.numFmtId),value=Number(raw);
    if(!Number.isFinite(value))return raw;
    if(!cache.has(id)){
      const code=custom.get(id) ?? builtIn.get(id);
      const pattern=code && code.length<=1024?code:undefined;
      // Sections are positive, negative, zero and text. Do not split quoted semicolons.
      const sections=pattern?.match(/(?:"[^"]*"|\\.|[^;"\\])*(?:;|$)/g)?.map(s=>s.replace(/;$/,'')) || [];
      if(sections.at(-1)==='')sections.pop();
      cache.set(id,sections.slice(0,3).map(compile));
    }
    const sections=cache.get(id);
    const render=sections[value<0 && sections.length>1?1:value===0 && sections.length>2?2:0];
    return render?.(value,date1904) ?? raw;
  };
}
module.exports={numberFormatter};
