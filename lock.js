const form=document.querySelector('form'),input=document.getElementById('password'),hint=document.getElementById('hint');
window.screenLock.backdrop(({colors,persisted})=>{
  if(colors){
    const img=document.getElementById('backdrop');
    img.src=colors;img.hidden=false;
  }
  document.getElementById('storage-warning').hidden=persisted;
});
window.addEventListener('focus',()=>input.focus());
input.oninput=()=>{hint.textContent='';input.removeAttribute('aria-invalid');};
form.onsubmit=async e=>{
  e.preventDefault();
  if(input.disabled)return;
  input.disabled=true;
  const password=input.value;input.value='';
  try{
    const result=await window.screenLock.unlock(password);
    if(result.ok)return;
    hint.textContent=result.error;
  }catch{hint.textContent='Повторите ввод.';}
  input.disabled=false;
  input.setAttribute('aria-invalid','true');input.focus();
};
