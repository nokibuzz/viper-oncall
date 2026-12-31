// The shift references example articles explicitly. Local notes remain unverified reference material.
const library = {
    articles: [], selected: null, editing: null,
    related(c) {
        const bySignal = {ALERT:'alert', DELAY:'delay', CRITICAL:'escalation',
            RECOVERED:'recovery', IMPACT_ENDED:'recovery', WORK_ACCEPTED:'recovery'};
        const topic = c.outcome ? 'recovery' : bySignal[c.latest.kind] ||
            (c.scope.service==='access-portal' ? 'access' : 'shift');
        return this.articles.find(a=>a.id==='sample-'+topic);
    },
    link(c) {
        const a=this.related(c);
        const guide=a ? `<button class="link" data-article="${esc(a.id)}">Guide · ${esc(a.title)} ↗</button>` : '';
        const local=this.articles.filter(note=>note.id.startsWith('note-') &&
            note.keywords.split(',').some(word=>word.trim().toLowerCase()===c.scope.service.toLowerCase()));
        if(!local.length) return guide;
        return guide+`<details class="references"><summary>Local references · ${local.length} unverified</summary>
            ${local.map(note=>`<button class="link" data-article="${esc(note.id)}">${esc(note.title)} ↗</button>`).join('')}
            </details>`;
    },
    search(text,collection='') {
        return knowledgeMatches(this.articles,text,collection).map(hit=>hit.article);
    },
    citation(article, question) {
        const passage=excerpt(article,question);
        if(!passage) return '';
        const body=passage.body.length>420 ? passage.body.slice(0,420).trimEnd()+'…' : passage.body;
        return `<div class="citation"><small>REFERENCE · ${article.id.startsWith('sample-')?'TRAINING EXAMPLE':'LOCAL NOTE'} · UNVERIFIED</small>
            <blockquote>${esc(body)}</blockquote>
            <button class="link" data-article="${esc(article.id)}" data-paragraph="${passage.index}">
                ${esc(article.title)} · v${article.revision} · ¶${passage.index+1} ↗</button>
            <p class="muted">${esc(article.source||'Source unspecified')}</p></div>`;
    },
    async load() {
        try {
            const res=await fetch('/api/knowledge',{headers:{'X-Client':'desk'}});
            if(!res.ok) throw Error();
            this.articles=await res.json();
            $('library-message').textContent='';
            const groups=[...new Set(this.articles.map(a=>a.collection))].sort();
            const options=groups.map(name=>`<option value="${esc(name)}">${esc(name)}</option>`).join('');
            const selected=$('collection').value;
            $('collection').innerHTML='<option value="">All collections</option>'+options;
            if(groups.includes(selected)) $('collection').value=selected;
            $('collections').innerHTML=options;
            this.render();
            if(state) render();
        } catch {
            $('library-message').textContent='Knowledge unavailable. Check local file permissions and reload.';
        }
    },
    open(id, paragraph) {
        this.selected=id;
        $('search').value='';
        $('collection').value='';
        tab('library');
        this.render();
        const passage=paragraph===undefined?null:$('passage-'+paragraph);
        if(passage) {passage.classList.add('cited'); passage.focus();}
        else if(window.innerWidth<701) $('article').scrollIntoView();
    },
    render() {
        const matches=this.search($('search').value,$('collection').value);
        const active=matches.find(a=>a.id===this.selected)||matches[0];
        this.selected=active?.id;
        $('results').innerHTML=matches.map(a=>`<button data-article="${esc(a.id)}" class="ticket ${a===active?'selected':''}">
            <span class="muted">${esc(a.collection)}</span><strong>${esc(a.title)}</strong></button>`).join('')||
            '<p class="note">No matching articles. Try fewer terms or another collection.</p>';
        $('article').hidden=!active;
        if(!active) { $('article').replaceChildren(); return; }
        const local=active.id.startsWith('note-');
        $('article').innerHTML=`<div class="between">${tag(local?'Local · unverified':'Example · unverified','amber')}
            ${local?'<button id="edit">Edit note</button>':''}</div>
            <h2>${esc(active.title)}</h2><p class="muted">${esc(active.collection)} · v${active.revision}</p>
            <div class="prose">${paragraphs(active.body).map((body,i)=>
                `<p tabindex="-1" id="passage-${i}">${esc(body)}</p>`).join('')}</div><hr>
            ${active.keywords?`<p><b>Keywords</b> · ${esc(active.keywords)}</p>`:''}
            <p><b>Source</b> · ${esc(active.source||'Unspecified')}</p>
            <p><b>Owner</b> · ${esc(active.owner||'Unspecified')}</p>`;
        if(local) $('edit').onclick=()=>this.edit(active);
    },
    edit(a) {
        this.editing=a;
        const form=$('note-form');
        form.reset();
        if(a) for (const field of form.querySelectorAll('[name]')) field.value=a[field.name];
        else form.elements.collection.value=$('collection').value;
        $('edit-title').textContent=a?'Edit note':'New note';
        $('editor-error').textContent='';
        $('editor').showModal();
    }
};
$('new').onclick=()=>library.edit(null);
$('search').oninput=$('collection').onchange=()=>library.render();
$('note-form').onsubmit=async e=>{
    e.preventDefault();
    const input=Object.fromEntries(new FormData(e.target));
    if(!input.title.trim()||!input.collection.trim()||!input.body.trim()) {
        $('editor-error').textContent='Enter a title, collection and content.';
        return;
    }
    $('save').disabled=true;
    try {
        const res=await fetch('/api/knowledge',{method:'POST',
            headers:{'Content-Type':'application/json','X-Client':'desk'},
            body:JSON.stringify({...input,id:library.editing?.id||'',revision:library.editing?.revision||0})});
        if(res.status===409) {
            $('editor-error').textContent='A newer version exists. Copy your edits and reload before retrying.';
            return;
        }
        if(!res.ok) throw Error();
        const saved=await res.json();
        $('editor').close();
        await library.load();
        library.open(saved.id);
    } catch { $('editor-error').textContent='Unable to save. Check local storage and try again.'; }
    finally { $('save').disabled=false; }
};
library.load();
refresh();
setInterval(()=>refresh(),3000);
