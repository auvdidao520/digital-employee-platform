import assert from 'node:assert/strict';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildChatTurn } from '../src/leader-chat/chat-turn.mjs';
import { readNativeWorkOrders } from '../src/leader-chat/native-work-orders.mjs';

test('reads only the authenticated turn, preserves native status and excludes legacy and child work', t => {
  const dir = mkdtempSync(join(tmpdir(),'dep-native-work-'));
  const dbPath = join(dir,'native.db');
  const db = new DatabaseSync(dbPath);
  t.after(() => { db.close(); unlinkSync(dbPath); rmdirSync(dir); });
  db.exec(`
    CREATE TABLE connector_events (seq INTEGER PRIMARY KEY, connector_instance TEXT,
      tenant_key TEXT, chat_id TEXT, event_id TEXT, message_id TEXT, conv_key TEXT,
      sender_id TEXT, kind TEXT, chat_type TEXT);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT,
      origin_seq INTEGER, origin_event TEXT, origin_instance TEXT, origin_scope TEXT,
      origin_chat TEXT, origin_message TEXT, origin_chat_type TEXT, requester_id TEXT,
      parent_id TEXT, created_at_ms INTEGER);
  `);
  const bind={instance:'dep',tenantId:'1',accountId:'1',conversationId:'leader-home'};
  const turn=(binding,turnId='one')=>buildChatTurn(binding,{turnId,text:'test',receivedAt:1});
  const a=turn(bind), b=turn({...bind,accountId:'2'}), sibling=turn(bind,'two');
  const enqueue=(item,seq)=>{
    const {scope,event}=item;
    db.prepare("INSERT INTO connector_events VALUES (?,?,?,?,?,?,?,?,'message.created','p2p')")
      .run(seq,scope.instance,scope.tenantId,scope.chatId,scope.eventId,scope.messageId,'conv:'+seq,event.actor.id);
  };
  [a,b,sibling].forEach((x,i)=>enqueue(x,i+1));
  const add=(item,seq,id,status,parent=null,requester=item.event.actor.id)=>{
    const {scope}=item;
    db.prepare("INSERT INTO tasks VALUES (?,'调研',?,?,?,?,?,?,?,'p2p',?,?,?)")
      .run(id,status,seq,scope.eventId,scope.instance,'conv:'+seq,scope.chatId,scope.messageId,requester,parent,seq);
  };
  add(a,1,'t1','running');
  add(a,1,'t2','done','t1');
  add(a,1,'t3','done',null,b.event.actor.id);
  add(a,1,'t5','waiting');
  add(a,1,'t6','blocked');
  add(a,1,'t7','dropped');
  add(b,2,'t4','done');
  add(a,1,'108','done');
  assert.deepEqual(readNativeWorkOrders(dbPath,[a,b,sibling]),[
    [{id:'t1',title:'调研',status:'执行中',active:true},
     {id:'t5',title:'调研',status:'待答复',active:true},
     {id:'t6',title:'调研',status:'执行受阻',active:true},
     {id:'t7',title:'调研',status:'已关闭',active:false}],
    [{id:'t4',title:'调研',status:'已完成',active:false}],
    [],
  ]);
  db.exec("UPDATE tasks SET status='done' WHERE id='t1'");
  assert.deepEqual(readNativeWorkOrders(dbPath,[a])[0][0],{id:'t1',title:'调研',status:'已完成',active:false});
  assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,8);
});
