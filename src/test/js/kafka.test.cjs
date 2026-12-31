const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classify,request,review}=require('../../../scripts/kafka.cjs');
const item={_time:'2026-01-01T10:00:00.001Z',environment:'prod.west',service_name:'svc',thread_name:'worker-1',
    _msg:'Exception caught during message processing, processor node: private-id Send failed TimeoutException Topic demo-retry not present in metadata UnknownTopicOrPartitionException'};
const stop={...item,_time:'2026-01-01T10:00:00.006Z',_msg:item._msg+' opted to SHUTDOWN_CLIENT'};
test('pair processing with shutdown, retain recurrence and separate threads',()=>{
    const r=classify([stop,item,{...stop,thread_name:'worker-2'},{...stop,_time:'2026-01-02T10:00:00Z'}]);
    assert.equal(r.length,3);
    assert.deepEqual(r[0].signals,['processing','shutdown']);
    assert.equal(r[0].category,'RETRY_TOPIC_METADATA');
    assert.ok(!JSON.stringify(r).includes('private-id'));
});
test('never merge scopes or infer an incident from a null value',()=>{
    const r=classify([item,{...stop,environment:'test.west'},{...stop,service_name:'another'}]);
    assert.equal(r.length,3);
    assert.equal(classify([{...stop,_msg:'opted to SHUTDOWN_CLIENT MismatchedInputException Cannot map null into type long'}])[0].category,'NULL_MAPPING');
    assert.equal(classify([{...stop,_msg:'opted to SHUTDOWN_CLIENT SerializationException Connection refused'}])[0].category,'DESERIALIZATION_CONNECTION');
    assert.equal(classify([{...stop,_msg:'opted to SHUTDOWN_CLIENT null'}])[0].category,'UNKNOWN');
});
test('bound one exact environment over seven days',()=>{
    const q=request('demo','prod.west',new Date('2026-01-08T10:00:00Z'));
    assert.equal(q.start,'2026-01-01T10:00:00.000Z');
    assert.match(q.query,/environment="prod.west"/);
    assert.throws(()=>request('demo','.*'));
    assert.throws(()=>request('demo',undefined));
});
test('one failed environment is marked and the others are still read',async()=>{
    const end=new Date('2026-01-08T10:00:00Z');
    const client={callTool:async({arguments:a})=>{
        if(a.query.includes('"test.west"')) throw Object.assign(Error('private-url'),{name:'TimeoutError'});
        return {content:[{type:'text',text:''}]};
    }};
    const config={team:'demo',kafkaEnvironments:['prod.west','test.west','test.east']};
    const own=new Date('2026-01-08T09:00:00Z');
    const reports=await review(client,config,{},{end,startFor:s=>s==='prod.west'?own:undefined});
    assert.deepEqual(reports.map(r=>[r.environment,r.failed]),
        [['prod.west',undefined],['test.west','timeout'],['test.east',undefined]]);
    assert.equal(reports[0].start,own.toISOString());
    assert.ok(!JSON.stringify(reports).includes('private-url'));
    await assert.rejects(review(client,{team:'demo',kafkaEnvironments:['test.west']},{},{end}));
    await assert.rejects(review(client,{team:'demo',kafkaEnvironments:Array.from({length:17},(_,i)=>'e'+i)},{},{end}),
        /Missing scopes/);
});
