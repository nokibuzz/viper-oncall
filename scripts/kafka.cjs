'use strict';

const processing='Exception caught during message processing, processor node:';
const shutdown='opted to SHUTDOWN_CLIENT';
const id=s=>typeof s==='string' && /^[a-zA-Z0-9._-]{1,160}$/.test(s);
function request(team,environment,end=new Date(),start=new Date(end-7*86400000)){
    if(!id(team)||!id(environment)) throw Error('Expected exact scope');
    if (start >= end || end - start > 7*86400000) throw Error("Invalid observation window");
    return {start:start.toISOString(),end:end.toISOString(),limit:51,
        query:'{team="'+team+'",environment="'+environment+'"} ("'+processing+'" OR "'+shutdown+
            '") | fields _time,environment,service_name,thread_name,_msg | sort by (_time) desc | limit 51'};
}

function category(message){
    if(message.includes('Send failed') && /retry/i.test(message) && message.includes('not present in metadata')
        && message.includes('UnknownTopicOrPartitionException')) return 'RETRY_TOPIC_METADATA';
    if(message.includes('MismatchedInputException') && /Cannot map .?null.? into type/.test(message)) return 'NULL_MAPPING';
    if(message.includes('SerializationException') && message.includes('Connection refused')) return 'DESERIALIZATION_CONNECTION';
    return 'UNKNOWN';
}

function classify(rows){
    const events=[];
    for(const row of [...rows].sort((a,b)=>Date.parse(a._time)-Date.parse(b._time))){
        const {_time:time,environment,service_name:service,thread_name:thread,_msg:msg}=row;
        if(!id(service)||!id(environment)||!Number.isFinite(Date.parse(time))||typeof msg!=='string'
            ||(!msg.includes(shutdown)&&!msg.includes(processing))) throw Error('Invalid observation');
        const kind=category(msg);
        const signal=msg.includes(shutdown)?'shutdown':'processing';
        // Error class names only. They let the same problem be recognised across environments.
        const errors=[...new Set(msg.match(/\b[A-Z][A-Za-z0-9]{2,60}(?:Exception|Error)\b/g)??[])].sort().slice(0,5);
        // Pair only adjacent stages on the same thread. Preserve both timestamps.
        const prev=events.findLast(e=>e.environment===environment&&e.service===service&&e.thread===thread);
        if(id(thread)&&signal==='shutdown'&&kind!=='UNKNOWN'&&prev?.category===kind&&
            prev.signals.length===1&&prev.signals[0]==='processing'&&Date.parse(time)-Date.parse(prev.times[0])<=1000){
            prev.signals.push(signal);
            prev.times.push(time);
            prev.errors=[...new Set([...prev.errors,...errors])].sort().slice(0,5);
        }else events.push({environment,service,thread:id(thread)?thread:null,category:kind,signals:[signal],times:[time],errors});
    }
    return events;
}

// Short cause of a failed read. Raw messages stay out: they can carry URLs or log content.
function failureReason(error){
    if(typeof error?.reason==='string') return error.reason;
    const code=error?.cause?.code??error?.code;
    const message=String(error?.message??'');
    const status=/HTTP (\d{3})/.exec(message)?.[1]??(Number.isInteger(code)&&code>=400&&code<600?String(code):null);
    if(error?.name==='TimeoutError'||error?.name==='AbortError'||code===-32001) return 'timeout';
    if(status) return 'HTTP '+status;
    if(typeof code==='string'&&/^[A-Z][A-Z0-9_]+$/.test(code)) return code;
    if(message==='fetch failed') return 'network';
    if(message==='Read failed') return 'server error';
    if(message==='Scope mismatch') return 'scope mismatch';
    if(error instanceof SyntaxError||message==='Unexpected response'||message==='Invalid observation')
        return 'invalid response';
    return 'unknown';
}

async function read(client,scope,args,end){
    const r=await client.callTool({name:'query',arguments:args},undefined,{timeout:25000});
    if(r.isError||!r.content.length)throw Error('Read failed');
    const rows=r.content.flatMap(o=>{
        if(o.type!=='text')throw Error('Unexpected response');
        return o.text.split('\n').filter(l=>l.trim()).map(l=>JSON.parse(l));
    });
    if(rows.some(o=>o.environment!==scope||Date.parse(o._time)<Date.parse(args.start)||Date.parse(o._time)>end.getTime()))
        throw Error('Scope mismatch');
    return {environment:scope,start:args.start,end:args.end,truncated:rows.length>50,
        matches:rows.slice(0,50).length,events:classify(rows.slice(0,50))};
}

// Environments are read and reported separately, in configured (priority) order.
// One failed environment is marked and never hides the others.
async function review(client,config,filters,{start,startFor,end=new Date()}={}){
    if(Object.keys(filters).length) throw Error('Fixed scope');
    const scopes=config.kafkaEnvironments;
    if(!Array.isArray(scopes)||!scopes.length||scopes.length>16||new Set(scopes).size!==scopes.length) throw Error('Missing scopes');
    const requests=scopes.map(scope=>({scope,args:request(config.team,scope,end,startFor?.(scope)??start)}));
    const reports=[],failures=[];
    for(let i=0;i<requests.length;i+=4){
        const batch=requests.slice(i,i+4);
        const results=await Promise.allSettled(batch.map(({scope,args})=>read(client,scope,args,end)));
        results.forEach((result,j)=>{
            if(result.status==='fulfilled') return reports.push(result.value);
            const {scope,args}=batch[j];
            failures.push(result.reason);
            reports.push({environment:scope,start:args.start,end:args.end,failed:failureReason(result.reason),
                truncated:false,matches:0,events:[]});
        });
    }
    if(failures.length===requests.length) throw failures[0];
    return reports;
}
module.exports={request,classify,review,failureReason};
