import { employeeRoles, validEmployeeRole } from "./team-expansion.js";

export const teamRoleDefaults = Object.freeze({
  product: { quota:3, examples:[["需求整理","整理目标、用户场景和优先级"],["用户反馈","归纳同类反馈并标出证据"],["验收检查","按验收标准检查交付"]] },
  engineering: { quota:4, examples:[["代码审查","检查职责、异常和重复逻辑"],["测试回归","按复现步骤验证行为"],["技术调研","比较设计取舍并附依据"],["交付记录","整理提交、验证和回退说明"]] },
  marketing: { quota:3, examples:[["受众研究","收集目标人群和需求线索"],["内容草稿","按目标渠道撰写内容草案"],["数据复盘","汇总指标变化和证据"]] }
});

export const teamRoleProfileMigration = `
  CREATE TABLE team_role_profiles (
    space_id INTEGER PRIMARY KEY REFERENCES spaces(id),
    role_tag TEXT NOT NULL CHECK(role_tag IN ('product','engineering','marketing')),
    default_quota INTEGER NOT NULL CHECK(default_quota BETWEEN 0 AND 1000)
  ) STRICT;
`;

export function teamRoleProfileStore(db,transaction,{ownerSpace,capacity}) {
  const read=db.prepare(`
    SELECT p.role_tag AS role,p.default_quota AS defaultQuota,q.quota IS NOT NULL AS manualQuota
    FROM team_role_profiles p LEFT JOIN team_employee_quotas q ON q.space_id=p.space_id WHERE p.space_id=?
  `);
  const save=db.prepare(`
    INSERT INTO team_role_profiles(space_id,role_tag,default_quota) VALUES(?,?,?)
    ON CONFLICT(space_id) DO UPDATE SET role_tag=excluded.role_tag, default_quota=excluded.default_quota
  `);
  const override=db.prepare("SELECT quota FROM team_employee_quotas WHERE space_id=?");
  return {
    teamRoleProfileForSpace(spaceId) {
      const row=read.get(spaceId);
      return row ? {...row,label:employeeRoles[row.role],examples:teamRoleDefaults[row.role].examples} : null;
    },
    setTeamRoleProfile(owner,role) {
      if (!validEmployeeRole(role)) return "invalid-role";
      return transaction(()=>{
        const spaceId=ownerSpace(owner);
        if (spaceId===undefined) return "missing";
        const quota=teamRoleDefaults[role].quota;
        if ((override.get(spaceId)?.quota ?? quota)<capacity(spaceId).used) return "too-many-employees";
        save.run(spaceId,role,quota);
        return "saved";
      });
    }
  };
}
