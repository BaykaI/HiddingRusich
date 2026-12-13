// Runs in Electron's isolated world for the selected document.
function browserDocument(action, args, revision) {
  let state = globalThis.rusichControls;
  if (!state || state.revision !== revision || state.document !== document || state.url !== location.href) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const page = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    state = {document, revision, url:location.href, page, sequence: 0, ids: new WeakMap(), targets: new Map(), choices: new WeakMap()};
    globalThis.rusichControls = state;
  }

  function kind(el) {
    if (el.tagName === 'SELECT') return 'select';
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return 'textbox';
    if (el.tagName === 'INPUT') {
      if (el.type === 'file') return 'file';
      if (['button', 'submit', 'reset'].includes(el.type)) return 'button';
      if (['checkbox', 'radio'].includes(el.type)) return el.type;
      if (['text', 'search', 'url', 'tel', 'email', 'password'].includes(el.type)) return 'textbox';
      if (['number','date','month','week','time','datetime-local','range','color'].includes(el.type)) return el.type;
      return '';
    }
    return el.getAttribute('role') || (el.tagName === 'A' ? 'link' : el.draggable ? 'draggable' : 'button');
  }

  const formats={number:'decimal',date:'YYYY-MM-DD',time:'HH:mm',month:'YYYY-MM',week:'YYYY-Www','datetime-local':'YYYY-MM-DDTHH:mm'};
  function editable(el) {
    return !el.readOnly && el.getAttribute('aria-readonly')!=='true' &&
      (kind(el)==='textbox' || (el instanceof HTMLInputElement && Object.hasOwn(formats,el.type)));
  }
  function fieldValue(el) {
    if(!(el instanceof HTMLInputElement) || !Object.hasOwn(formats,el.type) || !args.text)return args.text;
    // Let Chromium apply the site's native constraints without first clearing
    // an existing value in the live form when a date or number is malformed.
    const probe=document.createElement('input');
    probe.type=el.type;
    for(const key of ['min','max','step','value'])if(el.hasAttribute(key))probe.setAttribute(key,el.getAttribute(key));
    probe.value=args.text;
    if(!probe.value)throw Error('Неверное значение. Формат поля: '+formats[el.type]+'.');
    if(probe.validity.rangeUnderflow || probe.validity.rangeOverflow || (el.step && probe.validity.stepMismatch))
      throw Error('Значение вне допустимого диапазона или не соответствует шагу поля.');
    return probe.value;
  }
  function composedParent(el){
    return el.assignedSlot || el.parentElement || el.getRootNode().host;
  }
  function activeElement(){
    let active=document.activeElement;
    while(active?.shadowRoot?.activeElement)active=active.shadowRoot.activeElement;
    return active;
  }
  function hitElement(x,y){
    let hit=document.elementFromPoint(x,y);
    while(hit?.shadowRoot){
      const inner=hit.shadowRoot.elementFromPoint(x,y);
      if(!inner || inner===hit)break;
      hit=inner;
    }
    return hit;
  }
  function label(el) {
    const ids = (el.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    const labelled = ids.map(id => el.getRootNode().getElementById(id)?.textContent || '').join(' ').trim();
    const names = Array.from(el.labels || [], node => {
      if (el.tagName !== 'SELECT' || !node.contains(el)) return node.innerText;
      const copy = node.cloneNode(true);
      copy.querySelectorAll('select').forEach(select => select.remove());
      return copy.textContent;
    }).join(' ');
    const caption = el.tagName === 'INPUT' && kind(el) === 'button' ? el.value : '';
    const words = labelled || el.getAttribute('aria-label') || names || caption ||
      (kind(el) !== 'textbox' && el.tagName !== 'SELECT' && el.innerText) || el.getAttribute('placeholder') || el.title || el.name || '';
    return String(words).replace(/\s+/g,' ').trim().slice(0,160);
  }

  function hitPoint(el) {
    if (!el.isConnected || el.matches(':disabled') ||
        !el.checkVisibility({opacityProperty:true, visibilityProperty:true})) return null;
    for(let node=el;node;node=composedParent(node))
      if(node.matches('[inert],[aria-disabled="true"],[aria-hidden="true"]'))return null;
    for (const rect of el.getClientRects()) {
      const left = Math.max(0,rect.left), right = Math.min(innerWidth,rect.right);
      const top = Math.max(0,rect.top), bottom = Math.min(innerHeight,rect.bottom);
      if (right <= left || bottom <= top) continue;
      for (const [px,py] of [[.5,.5],[.2,.2],[.8,.8],[.8,.2],[.2,.8]]) {
        const x = left+(right-left)*px, y = top+(bottom-top)*py;
        for(let hit=hitElement(x,y);hit;hit=composedParent(hit))if(hit===el)return {x,y};
      }
    }
    return null;
  }

  function target() {
    const record = state.targets.get(args.target);
    if (!record || !record.el.isConnected || kind(record.el) !== record.kind || label(record.el) !== record.name)
      throw Error('Элемент изменился. Прочитайте вкладку ещё раз.');
    const point = hitPoint(record.el);
    if (!point) throw Error('Элемент скрыт, перекрыт или недоступен. Прочитайте вкладку ещё раз.');
    return {el:record.el, point};
  }

  function checkboxState(el) {
    if (el instanceof HTMLInputElement && el.type === 'checkbox') return el.indeterminate ? 'mixed' : el.checked;
    if (!['checkbox','switch'].includes(kind(el))) return null;
    const checked = el.getAttribute('aria-checked');
    return checked === 'mixed' ? 'mixed' : checked === 'true' ? true : checked === 'false' ? false : null;
  }

  function unavailableOption(option) {
    const group = option.closest('optgroup');
    return option.matches(':disabled') || Boolean(option.closest('[hidden],[inert],[aria-disabled="true"]')) ||
      [option,group].some(node => node && (getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden'));
  }

  function optionsPage(select, start, size) {
    const options = [], end = Math.min(select.options.length, start + size);
    for (let i = start; i < end; i++) {
      const item = select.options[i];
      const group = item.closest('optgroup')?.label || '';
      let choice = state.choices.get(item);
      if (!choice || choice.label !== item.label || choice.value !== item.value || choice.group !== group || choice.select !== select) {
        choice = {id:++state.sequence, select, label:item.label, value:item.value, group};
        state.choices.set(item,choice);
      }
      options.push({option:i+'-'+choice.id, label:item.label.slice(0,320), value:item.value.slice(0,320),
        group:group.slice(0,160), selected:item.selected, disabled:unavailableOption(item)});
    }
    return {options, nextOptionOffset:end<select.options.length ? end : null};
  }

  if (action === 'read_tab') {
    const roots=[document],parts=[document.body?.innerText || ''];
    for(const root of roots){
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
      while(walker.nextNode()){
        const shadow=walker.currentNode.shadowRoot;
        if(!shadow || shadow.mode!=='open')continue;
        roots.push(shadow);
        for(const node of shadow.childNodes){
          const element=node.nodeType===Node.TEXT_NODE?shadow.host:node;
          if(!element.checkVisibility?.({opacityProperty:true,visibilityProperty:true}))continue;
          const words=node.nodeType===Node.TEXT_NODE?node.textContent:node.innerText;
          if(words?.trim())parts.push(words);
        }
      }
    }
    function* findAll(selector){
      for(const root of roots)yield* root.querySelectorAll(selector);
    }
    const text=parts.join('\n');
    const end = Math.min(text.length, args.offset+24000);
    const targets = new Map(), controls = [];
    const elements = findAll('button,a[href],input,textarea,select,[contenteditable],[draggable=true],[ondrop],[ondragover],[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[role="combobox"],[role="listbox"],[role="option"]');
    let index = 0, nextControlOffset = null;
    for (const el of elements) {
      if (el.tagName !== 'INPUT' && el.hasAttribute('contenteditable') && !el.isContentEditable && !el.getAttribute('role')) continue;
      const type = kind(el);
      if (!type || (type==='file' ? el.matches(':disabled') || el.webkitdirectory : !hitPoint(el))) continue;
      if (index++ < args.controlOffset) continue;
      if (controls.length === 100) {nextControlOffset = index-1; break;}
      const name = label(el);
      let record = state.ids.get(el);
      if (!record || record.kind !== type || record.name !== name) {
        record = {el,kind:type,name,ref:state.page+'-'+(++state.sequence)};
        state.ids.set(el,record);
      }
      targets.set(record.ref,record);
      const control={target:record.ref,kind:type,name,editable:editable(el)};
      if (el === activeElement()) control.focused = true;
      if(el instanceof HTMLInputElement && Object.hasOwn(formats,type)){
        control.format=formats[type];
        for(const key of ['min','max','step'])if(el[key])control[key]=el[key].slice(0,80);
      }
      if (el instanceof HTMLSelectElement) Object.assign(control,{multiple:el.multiple},optionsPage(el,0,8));
      if (type === 'checkbox' || type === 'switch') control.checked = checkboxState(el);
      if (el.hasAttribute('aria-expanded')) control.expanded = el.getAttribute('aria-expanded') === 'true';
      if (type === 'option') control.selected = el.getAttribute('aria-selected') === 'true';
      if (type==='file'){control.multiple=el.multiple;control.accept=el.accept.slice(0,320);}
      if (el.tagName==='A' && /^https?:$/.test(el.protocol) && !el.username && !el.password && el.href.length<=6144) control.url=el.href;
      controls.push(control);
    }
    state.targets = targets;
    const frames=[];
    state.frames=new Map();
    for(const frame of findAll('iframe,frame')){
      if(!hitPoint(frame))continue;
      let ref=state.ids.get(frame);
      if(!ref || !ref.frameId){
        ref={frameId:state.page+'-frame-'+(++state.sequence)};
        state.ids.set(frame,ref);
      }
      state.frames.set(ref.frameId,frame);
      frames.push({frameId:ref.frameId,title:(frame.title || frame.name || '').slice(0,160),url:frame.src.slice(0,512)});
      if(frames.length===50)break;
    }
    return {text:text.slice(args.offset,end),nextOffset:end<text.length?end:null,
      page:state.page,controls,nextControlOffset,frames};
  }
  if(action==='frame' || action==='frame_point'){
    const element=state.frames?.get(args.frameId);
    if(!element || !hitPoint(element))throw Error('Встроенная страница закрыта или перекрыта.');
    if(action==='frame')return element;
    const rect=element.getBoundingClientRect();
    const x=rect.left+(element.clientLeft+args.point.x)*rect.width/element.offsetWidth;
    const y=rect.top+(element.clientTop+args.point.y)*rect.height/element.offsetHeight;
    if(hitElement(x,y)!==element)throw Error('Элемент встроенной страницы перекрыт.');
    return {x,y};
  }

  if (action === 'check_page') {
    if(args.page!==state.page) throw Error('Страница изменилась. Прочитайте вкладку ещё раз.');
    return true;
  }
  if (action === 'upload_input' || action === 'check_upload') {
    const record=state.targets.get(args.target), el=record?.el;
    if (!el?.isConnected || record.kind!=='file' || el.type!=='file' || el.matches(':disabled') || el.webkitdirectory ||
        label(el)!==record.name) throw Error('Поле выбора файла изменилось. Прочитайте вкладку ещё раз.');
    return action==='check_upload' ? true : el;
  }
  if (action === 'click' || action === 'drag') return target().point;

  if (action === 'set_checked' || action === 'checkbox_state') {
    const {el,point} = target();
    let checked = checkboxState(el);
    if (checked === null) throw Error('Выберите флажок с доступным состоянием.');
    if (action === 'set_checked' && checked === 'mixed' && el instanceof HTMLInputElement && el.checked === args.checked) {
      // A click here would invert the underlying value and notify the form of the opposite choice.
      el.indeterminate = false;
      el.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      checked = checkboxState(target().el);
      if (checked !== args.checked) throw Error('Страница отклонила изменение флажка.');
      return {checked,changed:true};
    }
    return {checked,point};
  }
  if (action === 'press_key') {
    const {el} = target();
    el.focus({preventScroll:true});
    if (activeElement() !== el || target().el !== el) throw Error('Элемент утратил фокус. Прочитайте вкладку ещё раз.');
    return true;
  }
  if (action === 'list_options' || action === 'select_option') {
    const {el} = target();
    if (!(el instanceof HTMLSelectElement)) throw Error('Выберите стандартный список. Для меню сайта используйте нажатие.');
    if (action === 'list_options') return optionsPage(el,args.offset ?? 0,50);
    const [index,id] = args.option.split('-').map(Number);
    const item = el.options[index], choice = item && state.choices.get(item);
    if (!choice || choice.id !== id || choice.select !== el || choice.label !== item.label || choice.value !== item.value ||
        choice.group !== (item.closest('optgroup')?.label || '') || unavailableOption(item))
      throw Error('Пункт списка изменился или недоступен. Прочитайте варианты ещё раз.');
    const selected = args.selected ?? true;
    if (!selected && !el.multiple) throw Error('Для этого списка выберите другой пункт.');
    const changed = item.selected !== selected;
    if (changed) {
      item.selected = selected;
      el.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      if (!el.isConnected || item.closest('select') !== el || item.selected !== selected)
        throw Error('Страница изменила выбор. Проверьте форму.');
    }
    return {label:choice.label.slice(0,320),selected,changed};
  }

  if (action === 'fill') {
    const {el} = target();
    if (!editable(el)) throw Error('Поле недоступно для ввода.');
    const value=fieldValue(el);
    el.focus({preventScroll:true});
    if (activeElement() !== el || !el.isConnected) throw Error('Поле утратило фокус. Прочитайте вкладку ещё раз.');
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = el.getRootNode().getSelection?.() || getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      if ((args.text || !range.collapsed) && !document.execCommand(args.text?'insertText':'delete',false,args.text))
        throw Error('Редактор отклонил изменение текста.');
    } else {
      if (el.maxLength >= 0 && args.text.length > el.maxLength) throw Error('Текст превышает лимит поля.');
      const event = {bubbles:true,composed:true,inputType:'insertReplacementText',data:value};
      if (!el.dispatchEvent(new InputEvent('beforeinput',{...event,cancelable:true})))
        throw Error('Страница отклонила ввод текста.');
      if (activeElement() !== el || target().el!==el || !editable(el) || fieldValue(el)!==value)
        throw Error('Поле изменилось перед вводом текста.');
      el.value = value;
      el.dispatchEvent(new InputEvent('input',event));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      if (el.isConnected && el.value !== value) throw Error('Страница изменила введённое значение. Проверьте поле.');
    }
    return {filled:true};
  }

  if (args.page !== state.page) throw Error('Страница изменилась. Прочитайте вкладку ещё раз.');
  const root = document.scrollingElement;
  let scroller = root;
  if (args.target || (root && root.scrollHeight <= root.clientHeight)) {
    const el = args.target ? target().el : hitElement(innerWidth/2,innerHeight/2);
    for (let node=el; node && node!==root; node=composedParent(node)) {
      if (node.scrollHeight>node.clientHeight && /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) {
        scroller=node;
        break;
      }
    }
  }
  if (!scroller) throw Error('У страницы нет области прокрутки.');
  const before = scroller.scrollTop;
  scroller.scrollBy({top:args.deltaY,behavior:'instant'});
  return {moved:scroller.scrollTop-before,top:scroller.scrollTop,
    atStart:scroller.scrollTop<=0,atEnd:scroller.scrollTop+scroller.clientHeight>=scroller.scrollHeight-1};
}
module.exports = browserDocument;
