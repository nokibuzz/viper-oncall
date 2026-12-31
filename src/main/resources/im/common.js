'use strict';

// Shared by the daily and the planning page.
const $=id=>document.getElementById(id);
const element=(name,value,kind)=>{
    const node=document.createElement(name);
    if(value!=null) node.textContent=value;
    if(kind) node.className=kind;
    return node;
};
const button=(text,action,title)=>{
    const node=element('button',text);
    node.type='button';
    if(title) node.title=title;
    node.addEventListener('click',action);
    return node;
};
function link(url,label) {
    try { if(new URL(url).protocol!=='https:') return element('span',label); } catch { return element('span',label); }
    const node=element('a',label);
    node.href=url;
    node.target='_blank';
    node.rel='noreferrer';
    return node;
}
const time=value=>new Date(value).toLocaleString('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const count=(number,one,many=one+'s')=>number+' '+(number===1 ? one : many);
function notice(text,bad,url) {
    $('notice').replaceChildren(element('span',text),...(url ? [link(url,'Open page')] : []),button('Close',()=>{ $('notice').hidden=true; }));
    $('notice').className=bad ? 'bad' : '';
    $('notice').hidden=false;
}
// Text that is being typed survives a new drawing of the page.
const typed=new Map();
const remember=(node,id,initial='')=>{
    node.value=typed.get(id) ?? initial;
    node.addEventListener('input',()=>typed.set(id,node.value));
    return node;
};
async function request(path,input) {
    const response=await fetch(path,{method:'POST',body:JSON.stringify(input ?? {})});
    if(!response.ok) throw Error((await response.json().catch(()=>({}))).reason ?? 'try again');
}
async function copy(text) {
    try { await navigator.clipboard.writeText(text); notice('Copied.'); } catch { notice('The browser did not allow copying.',true); }
}
