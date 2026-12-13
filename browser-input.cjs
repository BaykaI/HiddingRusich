const keyCodes={
  Backspace:8,Tab:9,Enter:13,Escape:27,Space:32,PageUp:33,PageDown:34,End:35,Home:36,
  ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Delete:46
};
function keyCombination(input){
  if(typeof input!=='string' || input.length>40)throw Error('Укажите сочетание клавиш.');
  const parts=input.split('+');
  const code=parts.pop();
  const ctrl=parts.includes('Ctrl');
  const shift=parts.includes('Shift');
  const alt=parts.includes('Alt');
  const letter=/^[aAyYzZ]$/.test(code) && ctrl && !alt;
  if(parts.length!==Number(ctrl)+Number(shift)+Number(alt) ||
     (!Object.hasOwn(keyCodes,code) && !letter) || (alt && !['ArrowUp','ArrowDown'].includes(code)))
    throw Error('Клавиша или сочетание не поддерживается.');
  const key=letter?(shift?code.toUpperCase():code.toLowerCase()):code==='Space'?' ':code;
  const text=!ctrl && !alt && (code==='Enter'?'\r':code==='Space'?' ':'');
  const details={key,code:letter?'Key'+code.toUpperCase():code,modifiers:(ctrl?2:0)+(shift?8:0)+(alt?1:0),
    windowsVirtualKeyCode:letter?code.toUpperCase().charCodeAt(0):keyCodes[code]};
  return {
    down:text?{...details,type:'keyDown',text,unmodifiedText:text}:{...details,type:'rawKeyDown'},
    up:{...details,type:'keyUp'}
  };
}

async function drag(tab,frame,from,to,verify){
  const debug=tab.webContents.debugger;
  const mouse=(type,point,button='left',buttons=1)=>frame.send('Input.dispatchMouseEvent',
    {type,...point,button,buttons,clickCount:type==='mouseMoved'?0:1});
  let data,pressed=false;
  const onDrag=(_,method,event,session)=>{if(method==='Input.dragIntercepted' && (!session || session===frame.sessionId))data=event.data;};
  debug.on('message',onDrag);
  try{
    await frame.send('Input.setInterceptDrags',{enabled:true});
    if(frame.sessionId)await debug.sendCommand('Input.setInterceptDrags',{enabled:true});
    verify();
    await mouse('mouseMoved',from,'none',0);
    await mouse('mousePressed',from);
    pressed=true;
    for(let i=1;i<=12 && !data;i++){
      verify();
      await mouse('mouseMoved',{x:from.x+(to.x-from.x)*i/12,y:from.y+(to.y-from.y)*i/12});
      await new Promise(resolve=>setTimeout(resolve,12));
    }
    if(data){
      for(const type of ['dragEnter','dragOver','drop']){
        verify();
        await frame.send('Input.dispatchDragEvent',{type,...to,data});
      }
    }
    verify();
    await mouse('mouseReleased',to,'left',0);
    pressed=false;
    return {dragged:true};
  }finally{
    debug.off('message',onDrag);
    if(!tab.isDestroyed()){
      if(pressed)await mouse('mouseReleased',{x:-1,y:-1},'left',0).catch(()=>{});
      await frame.send('Input.setInterceptDrags',{enabled:false}).catch(()=>{});
      if(frame.sessionId)await debug.sendCommand('Input.setInterceptDrags',{enabled:false}).catch(()=>{});
    }
  }
}
module.exports={keyCombination,drag};
