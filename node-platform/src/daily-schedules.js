import { randomUUID } from "node:crypto";
import { positiveSafeInteger, validBindingKey, validBridgeBinding } from "./vika-identifiers.js";
import { dispatchTitle, serializeVikaOrder } from "./vika-submit-order.js";

const day = 86_400_000;
const minute = 60_000;
const leaseLength = 30_000;
const states = new Set(["accepted", "unconfirmed", "target-unavailable", "rejected", "conflict"]);
export const scheduleZones = new Map([["Asia/Shanghai", 480], ["UTC", 0]]);

export function scheduleFields({ member, time, zone, instruction }) {
  const memberId = Number(member);
  const toMinute = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(time ?? "");
  if (!/^[1-9][0-9]*$/.test(member ?? "") || !positiveSafeInteger(memberId) ||
      !toMinute || !scheduleZones.has(zone)) return null;
  const title=dispatchTitle(instruction);
  // Reserve enough room for the largest SQLite safe-integer attempt plus UUID.
  const key="9007199254740991-00000000-0000-0000-0000-000000000000";
  if (!title || !serializeVikaOrder({key,title,text:instruction})) return null;
  return { memberId, minuteOfDay:Number(toMinute[1])*60+Number(toMinute[2]), zone, instruction };
}

// Equivalent representations of the same daily trigger (e.g. 09:00
// Asia/Shanghai and 01:00 UTC) share one UTC minute of day.
function utcMinuteOfDay(minuteOfDay, zone) {
  return (minuteOfDay-scheduleZones.get(zone)+1440)%1440;
}

export function nextDaily(minuteOfDay, zone, now) {
  const offset = scheduleZones.get(zone)*minute;
  const start = Math.floor((now+offset)/day)*day-offset;
  const today = start+minuteOfDay*minute;
  return today>now ? today : today+day;
}

export function timeOfDay(minutes) {
  return String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0");
}

export function scheduledTime(date,zone) {
  return new Date(date+scheduleZones.get(zone)*minute).toISOString().slice(0,16).replace("T"," ")+(zone==="UTC"?" UTC":" 北京时间");
}

export const dailyScheduleMigration = `
  CREATE TABLE daily_schedules (
    id INTEGER PRIMARY KEY,
    space_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    binding_key TEXT NOT NULL,
    bridge_port INTEGER NOT NULL,
    bridge_binding TEXT NOT NULL,
    minute_of_day INTEGER NOT NULL CHECK(minute_of_day BETWEEN 0 AND 1439),
    zone TEXT NOT NULL CHECK(zone IN ('Asia/Shanghai','UTC')),
    instruction TEXT NOT NULL,
    next_due INTEGER NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
    FOREIGN KEY (space_id,member_id) REFERENCES team_members(space_id,id),
    FOREIGN KEY (member_id,generation) REFERENCES vika_bindings(member_id,generation)
  ) STRICT;
  CREATE INDEX daily_schedules_due ON daily_schedules(paused,next_due,id);
  CREATE INDEX daily_schedules_space ON daily_schedules(space_id,id);
  CREATE UNIQUE INDEX daily_schedules_no_duplicates ON daily_schedules (
    space_id,member_id,((minute_of_day + CASE zone WHEN 'Asia/Shanghai' THEN 960 ELSE 0 END) % 1440),instruction
  );
  CREATE TABLE daily_runs (
    id INTEGER PRIMARY KEY,
    schedule_id INTEGER NOT NULL REFERENCES daily_schedules(id),
    due_at INTEGER NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    member_id INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    binding_key TEXT NOT NULL,
    bridge_port INTEGER NOT NULL,
    bridge_binding TEXT NOT NULL,
    instruction TEXT NOT NULL,
    triggered_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'triggered' CHECK(status IN ('triggered','accepted','unconfirmed','target-unavailable','rejected','conflict')),
    lease_key TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    UNIQUE(schedule_id,due_at)
  ) STRICT;
  CREATE INDEX daily_runs_due ON daily_runs(status,lease_until,id);
`;

// Called under the same write lock that resumes an employee. Clear missed
// slots without issuing work and retain an honest receipt for prior attempts.
export function advanceAfterEmployeePause(db) {
  const overdue=db.prepare(`
    SELECT id,minute_of_day AS minuteOfDay,zone FROM daily_schedules
    WHERE space_id=? AND member_id=? AND generation=? AND paused=0 AND next_due<=?`);
  const advance=db.prepare("UPDATE daily_schedules SET next_due=? WHERE id=?");
  const retire=db.prepare(`
    UPDATE daily_runs AS run SET status=CASE WHEN EXISTS (
      SELECT 1 FROM dispatch_intents AS intent WHERE intent.space_id=? AND intent.request_id=run.request_id
    ) THEN 'unconfirmed' ELSE 'target-unavailable' END, lease_key=NULL,lease_until=0
    WHERE run.member_id=? AND run.generation=? AND run.status='triggered' AND run.due_at<=?
      AND EXISTS (SELECT 1 FROM daily_schedules AS plan WHERE plan.id=run.schedule_id AND plan.space_id=?)`);
  return (spaceId,memberId,generation,now) => {
    for (const row of overdue.all(spaceId,memberId,generation,now)) {
      advance.run(nextDaily(row.minuteOfDay,row.zone,now),row.id);
    }
    retire.run(spaceId,memberId,generation,now,spaceId);
  };
}

export function canceledUnsentScheduleLookup(db) {
  const read=db.prepare(`SELECT 1
    FROM daily_runs run JOIN daily_schedules plan ON plan.id=run.schedule_id
    WHERE plan.space_id=? AND run.request_id=? AND run.status='target-unavailable'`);
  return (spaceId,requestId) => Boolean(read.get(spaceId,requestId));
}

export function currentScheduleLeaseLookup(db) {
  const read=db.prepare(`SELECT 1
    FROM daily_runs run JOIN daily_schedules plan ON plan.id=run.schedule_id
    WHERE plan.space_id=? AND run.request_id=? AND run.id=? AND run.member_id=?
      AND run.generation=? AND run.status='triggered' AND run.lease_key=? AND run.lease_until>?`);
  return (spaceId,requestId,approval,{id,key,now})=>Boolean(
    approval && read.get(spaceId,requestId,id,approval.memberId,approval.generation,key,now)
  );
}

export function dailyScheduleStore(db, transaction) {
  const currentBinding = db.prepare(`
    SELECT 1 FROM vika_bindings b JOIN team_members m ON m.id=b.member_id
    WHERE m.space_id=? AND m.id=? AND m.role='employee' AND b.generation=?
      AND b.binding_key=? AND b.state='pending_verification'
  `);
  const planRow = "id,space_id AS spaceId,member_id AS memberId,generation,binding_key AS bindingKey,"+
    "bridge_port AS port,bridge_binding AS expectedBinding,minute_of_day AS minuteOfDay,zone,instruction,next_due AS nextDue,paused";
  const ownPlan = db.prepare("SELECT "+planRow+" FROM daily_schedules WHERE space_id=? AND id=?");
  const plans = db.prepare(`
    SELECT s.id,s.member_id AS memberId,s.generation,s.binding_key AS bindingKey,
      s.bridge_port AS port,s.bridge_binding AS expectedBinding,
      s.minute_of_day AS minuteOfDay,s.zone,s.instruction,
      s.next_due AS nextDue,s.paused,m.name AS employee
    FROM daily_schedules s JOIN team_members m ON m.id=s.member_id AND m.space_id=s.space_id
    WHERE s.space_id=? ORDER BY s.id DESC
  `);
  const listRuns = db.prepare(`
    SELECT r.due_at AS due,r.triggered_at AS triggeredAt,
      CASE WHEN v.decision='accepted' THEN 'owner-accepted'
           WHEN v.decision='returned' THEN 'owner-returned'
           WHEN q.intent_id IS NOT NULL THEN 'reported'
           WHEN o.state IS NOT NULL THEN o.state
           WHEN a.intent_id IS NOT NULL THEN 'accepted'
           WHEN i.id IS NOT NULL AND r.status='target-unavailable' THEN 'unconfirmed'
           ELSE r.status END AS status,
      k.anchor,m.name AS employee,r.schedule_id AS scheduleId,r.id
    FROM daily_runs r JOIN daily_schedules s ON s.id=r.schedule_id
    JOIN team_members m ON m.id=r.member_id AND m.space_id=s.space_id
    LEFT JOIN dispatch_intents i ON i.space_id=s.space_id AND i.request_id=r.request_id AND i.member_id=r.member_id
    LEFT JOIN dispatch_public_anchors k ON k.intent_id=i.id
    LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id
    LEFT JOIN dispatch_results q ON q.intent_id=a.intent_id
    LEFT JOIN task_owner_reviews v ON v.intent_id=q.intent_id
    LEFT JOIN dispatch_terminal_observations o ON o.intent_id=a.intent_id
    WHERE s.space_id=? ORDER BY r.id DESC LIMIT 50
  `);
  const count = db.prepare("SELECT COUNT(*) AS n FROM daily_schedules WHERE space_id=?");
  const insert = db.prepare(`
    INSERT INTO daily_schedules(space_id,member_id,generation,binding_key,bridge_port,bridge_binding,minute_of_day,zone,instruction,next_due)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING
  `);
  const update = db.prepare(`
    UPDATE daily_schedules SET member_id=?,generation=?,binding_key=?,bridge_port=?,bridge_binding=?,minute_of_day=?,zone=?,instruction=?,next_due=?
    WHERE space_id=? AND id=?
  `);
  const pause = db.prepare("UPDATE daily_schedules SET paused=?,next_due=? WHERE space_id=? AND id=?");
  const duePlans = db.prepare("SELECT "+planRow+" FROM daily_schedules WHERE paused=0 AND next_due<=? ORDER BY next_due,id");
  const advance = db.prepare("UPDATE daily_schedules SET next_due=? WHERE id=?");
  const reserve = db.prepare(`
    INSERT INTO daily_runs(schedule_id,due_at,request_id,member_id,generation,binding_key,bridge_port,bridge_binding,instruction,triggered_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT (schedule_id,due_at) DO NOTHING
  `);
  const expired = db.prepare(`
    SELECT r.id,s.space_id AS spaceId,r.member_id AS memberId,r.generation,r.binding_key AS bindingKey,
      r.bridge_port AS port,r.bridge_binding AS expectedBinding,r.request_id AS requestId,r.instruction
    FROM daily_runs r JOIN daily_schedules s ON s.id=r.schedule_id
    WHERE r.status='triggered' AND r.lease_until<=? ORDER BY r.id LIMIT 1
  `);
  const lease = db.prepare("UPDATE daily_runs SET lease_key=?,lease_until=? WHERE id=?");
  const finish = db.prepare(`
    UPDATE daily_runs SET status=?,lease_key=NULL,lease_until=0
    WHERE id=? AND status='triggered' AND lease_key=?
  `);
  function sameTarget(spaceId, fields, approval) {
    return approval && approval.spaceId===spaceId && approval.memberId===fields.memberId &&
      positiveSafeInteger(approval.generation) && validBindingKey(approval.bindingKey) &&
      Number.isInteger(approval.port) && approval.port>0 && approval.port<=65535 && validBridgeBinding(approval.expectedBinding) &&
      Boolean(currentBinding.get(spaceId,fields.memberId,approval.generation,approval.bindingKey));
  }
  // Caller must hold the write transaction.
  function registerDue(now) {
    let registered=0;
    for (const due of duePlans.all(now)) {
      // After downtime, catch up at most the newest missed daily slot; never enqueue a burst.
      const slot=due.nextDue+Math.floor((now-due.nextDue)/day)*day;
      registered+=reserve.run(due.id,slot,randomUUID(),due.memberId,due.generation,due.bindingKey,due.port,due.expectedBinding,due.instruction,now).changes;
      advance.run(nextDaily(due.minuteOfDay,due.zone,now),due.id);
    }
    return registered;
  }
  return {
    dailySchedulesForSpace: spaceId => transaction(()=>({ plans:plans.all(spaceId),runs:listRuns.all(spaceId) }),"read"),
    dailyScheduleForSpace: (spaceId,id) => {
      const plan=ownPlan.get(spaceId,id);
      if (!plan) return null;
      const { memberId,generation,bindingKey,port,expectedBinding,
        minuteOfDay,zone,instruction,paused,nextDue }=plan;
      return { id,memberId,generation,bindingKey,port,expectedBinding,
        minuteOfDay,zone,instruction,paused,nextDue };
    },
    saveDailySchedule(spaceId, id, input, approval, now) {
      const fields = scheduleFields(input);
      if (!fields) return "invalid";
      return transaction(()=>{
        const current=id!==null ? ownPlan.get(spaceId,id) : null;
        if (id!==null && !current) return "missing";
        if (!sameTarget(spaceId,fields,approval)) return "target-unavailable";
        // Re-saving an enabled plan without changing its employee, content
        // or daily trigger must not skip a slot that is already due but not
        // yet claimed: keep the original next_due so it stays claimable.
        // Any real change (or a paused plan) recomputes from now as before;
        // resuming a paused plan also recomputes in setDailySchedulePaused.
        const unchanged=current && !current.paused && current.memberId===fields.memberId &&
          current.instruction===fields.instruction &&
          utcMinuteOfDay(current.minuteOfDay,current.zone)===utcMinuteOfDay(fields.minuteOfDay,fields.zone);
        const nextDue=unchanged ? current.nextDue : nextDaily(fields.minuteOfDay,fields.zone,now);
        const values=[fields.memberId,approval.generation,approval.bindingKey,approval.port,approval.expectedBinding,
          fields.minuteOfDay,fields.zone,fields.instruction,nextDue];
        if (id!==null) {
          try { update.run(...values,spaceId,id); }
          catch(error) {
            if (error.errcode===2067) return "duplicate"; // SQLITE_CONSTRAINT_UNIQUE
            throw error;
          }
        } else {
          if (count.get(spaceId).n>=20) return "limit";
          if (insert.run(spaceId,...values).changes!==1) return "duplicate";
        }
        return "saved";
      });
    },
    setDailySchedulePaused(spaceId,id,paused,now) {
      return transaction(()=>{
        const current=ownPlan.get(spaceId,id);
        if (!current) return false;
        if (Boolean(current.paused)===paused) return true;
        pause.run(Number(paused),paused?current.nextDue:nextDaily(current.minuteOfDay,current.zone,now),spaceId,id);
        return true;
      });
    },
    // Registration is decoupled from outbound dispatch: every due plan gets
    // its run row (stable request id, original binding snapshot) and its
    // next_due advanced in one pass, so a slow dispatch for one employee
    // can never leave another employee's due slot unregistered. Reserving
    // is idempotent per (schedule, slot); claiming below only leases.
    registerDueDailySchedules(now) {
      return transaction(()=>registerDue(now));
    },
    claimDailySchedule(now) {
      return transaction(()=>{
        registerDue(now);
        const run=expired.get(now);
        if (!run) return null;
        const leaseKey=randomUUID();
        lease.run(leaseKey,now+leaseLength,run.id);
        return { ...run,leaseKey };
      });
    },
    finishDailySchedule(run,status) {
      if (!states.has(status)) throw Error("Unknown schedule result");
      return transaction(()=>finish.run(status,run.id,run.leaseKey).changes===1);
    }
  };
}
