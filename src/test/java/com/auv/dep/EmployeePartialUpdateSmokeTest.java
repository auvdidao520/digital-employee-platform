package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.service.EmployeeService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 部分更新回归（PR #75 CR-1）：update 的展示字段校验只应在 name 非 null 时触发——
 * 1. 只传 id + status 的启停必须成功（name=null 不得被姓名校验拒绝），且不改动原姓名；
 * 2. update 携带非法姓名（非 null）仍被拒；
 * 3. create 缺姓名仍被拒（创建口径不变）。
 */
public class EmployeePartialUpdateSmokeTest {
    private static final int SEED_SPACE = 1;

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    private EmployeeService employees() {
        return ctx.getBean(EmployeeService.class);
    }

    @Test
    public void enableDisableWithOnlyIdAndStatusSucceeds() {
        DigitalEmployee before = employees().get(SEED_SPACE, 2);
        assertNotNull(before);
        String originalName = before.getName();

        DigitalEmployee disable = new DigitalEmployee();
        disable.setId(2);
        disable.setStatus("停用");
        assertTrue("只传 id+status 的停用应成功", employees().update(SEED_SPACE, disable));
        DigitalEmployee disabled = employees().get(SEED_SPACE, 2);
        assertEquals("停用", disabled.getStatus());
        assertEquals("部分更新不得改动姓名", originalName, disabled.getName());

        DigitalEmployee enable = new DigitalEmployee();
        enable.setId(2);
        enable.setStatus("空闲");
        assertTrue("只传 id+status 的启用应成功", employees().update(SEED_SPACE, enable));
        DigitalEmployee enabled = employees().get(SEED_SPACE, 2);
        assertTrue(!"停用".equals(enabled.getStatus()));
        assertEquals(originalName, enabled.getName());
    }

    @Test
    public void emptyRoleTypeDoesNotClearExistingRole() {
        // #315：前端 select 无匹配选项时带 roleType:""，空串不得清空既有岗位
        DigitalEmployee before = employees().get(SEED_SPACE, 2);
        assertNotNull(before);
        String originalRole = before.getRoleType();
        assertNotNull(originalRole);

        DigitalEmployee renameOnly = new DigitalEmployee();
        renameOnly.setId(2);
        renameOnly.setName(before.getName());
        renameOnly.setRoleType("");
        assertTrue(employees().update(SEED_SPACE, renameOnly));
        assertEquals("空岗位不得清空既有岗位", originalRole,
                employees().get(SEED_SPACE, 2).getRoleType());

        DigitalEmployee changeRole = new DigitalEmployee();
        changeRole.setId(2);
        changeRole.setRoleType("需求分析");
        assertTrue(employees().update(SEED_SPACE, changeRole));
        assertEquals("显式改岗位仍应保存", "需求分析",
                employees().get(SEED_SPACE, 2).getRoleType());
    }

    @Test
    public void updateWithIllegalNameStillRejected() {
        DigitalEmployee bad = new DigitalEmployee();
        bad.setId(2);
        bad.setName("<script>alert(1)</script>");
        try {
            employees().update(SEED_SPACE, bad);
            fail("update 携带含尖括号的姓名（非 null）应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期：非 null 的非法姓名仍走纵深校验
        }
    }

    @Test
    public void createWithoutNameStillRejected() {
        DigitalEmployee noName = new DigitalEmployee();
        noName.setRoleType("编码");
        try {
            employees().create(SEED_SPACE, noName);
            fail("create 缺姓名应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期：创建口径不变，姓名必填
        }
    }
}
