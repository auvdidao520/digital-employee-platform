package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.service.UserService;
import com.auv.dep.service.VikaNativeWorkOrderService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.*;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.mock.web.MockServletContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.XmlWebApplicationContext;

import javax.sql.DataSource;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.Assert.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

public class NativeWorkOrderMvcTest {
    @ClassRule public static final TemporaryFolder directory=TemporaryFolder.builder().assureDeletion().build();
    private static final String BINDING="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    private static final String TOKEN="test-token-not-a-real-secret-0123456789";
    private static final ObjectMapper JSON=new ObjectMapper();
    private static final AtomicInteger submissions=new AtomicInteger();
    private static volatile boolean delivered;
    private static volatile String nativeReportTaskId;
    private static volatile String nativeDraft="native-result: forty-three";
    private static volatile String currentBinding=BINDING;
    private static HttpServer server;
    private static ClassPathXmlApplicationContext root;
    private static XmlWebApplicationContext web;
    private static MockMvc mvc;
    private static JdbcTemplate db;
    private static SysUser owner,other;

    @BeforeClass public static void setup() throws Exception {
        server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/", exchange -> {
            try {
                String path=exchange.getRequestURI().getPath();
                Map<String,Object> data=new LinkedHashMap<>();
                int code=200;
                if (!("Bearer "+TOKEN).equals(exchange.getRequestHeaders().getFirst("Authorization"))) code=401;
                else if ("/health".equals(path)) {data.put("ready",true);data.put("binding",currentBinding);}
                else if (!currentBinding.equals(exchange.getRequestHeaders().getFirst("X-DEP-Binding"))) code=409;
                else if ("POST".equals(exchange.getRequestMethod())) {
                    JsonNode body=JSON.readTree(exchange.getRequestBody());
                    if ("bad transport".equals(body.path("title").asText())) code=400;
                    else {
                        submissions.incrementAndGet();
                        data.put("key",body.path("key").asText());data.put("binding",currentBinding);data.put("queued",true);
                    }
                } else if (path.startsWith("/work-order-results/")) {
                    String taskId=nativeReportTaskId;
                    if (taskId==null) code=404;
                    else {
                        data.put("binding",currentBinding);
                        data.put("key",path.substring(path.lastIndexOf('/')+1));
                        Map<String,Object> report=new LinkedHashMap<>();
                        report.put("state","result");
                        report.put("taskId",taskId);
                        report.put("round",1);
                        report.put("reportId",1);
                        report.put("draft",nativeDraft);
                        report.put("summary","native-summary: forty-three");
                        data.put("result",report);
                    }
                } else {
                    String key=path.substring(path.lastIndexOf('/')+1);
                    data.put("binding",BINDING);data.put("key",key);
                    Map<String,Object> order=new LinkedHashMap<>();
                    order.put("id","t1");order.put("status","done");order.put("draft","43");
                    data.put("orders",Collections.singletonList(order));
                    Map<String,Object> receipt=new LinkedHashMap<>();
                    receipt.put("idempotencyKey","final-key");receipt.put("messageId",key+":a1");
                    receipt.put("action","message.reply");receipt.put("body","43");
                    receipt.put("bodySha256","44cb730c420480a0477b505ae68af508fb90f96cf0ec54c6ad16949dd427f13a");
                    data.put("delivered",delivered?Collections.singletonList(receipt):Collections.emptyList());
                }
                byte[] bytes=JSON.writeValueAsBytes(data);
                exchange.getResponseHeaders().set("Content-Type","application/json");
                exchange.sendResponseHeaders(code,bytes.length);
                exchange.getResponseBody().write(bytes);
            } finally { exchange.close(); }
        });
        server.start();
        Map<String,Object> props=new HashMap<>();
        props.put("dep.vika.bridge-url","http://127.0.0.1:"+server.getAddress().getPort());
        props.put("dep.vika.username","admin");props.put("dep.vika.bridge-token",TOKEN);
        root=SmokeTestContext.open(directory.getRoot(),props);
        db=new JdbcTemplate(root.getBean(DataSource.class));
        UserService users=root.getBean(UserService.class);
        owner=users.login("admin","123456");other=users.login("viewer","123456");
        assertNotNull(owner);assertNotNull(other);
        web=new XmlWebApplicationContext();web.setParent(root);web.setServletContext(new MockServletContext());
        web.setConfigLocation("classpath:spring-mvc.xml");web.refresh();
        mvc=MockMvcBuilders.webAppContextSetup(web).build();
    }
    @AfterClass public static void cleanup() {
        if(web!=null)web.close();if(root!=null)root.close();if(server!=null)server.stop(0);
    }
    private static MockHttpSession session(SysUser user) {
        MockHttpSession s=new MockHttpSession();s.setAttribute("loginUser",user);
        s.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR,
            user.getPwdVersion()==null?0:user.getPwdVersion());return s;
    }
    @After public void resetReportFixture() {
        nativeReportTaskId=null;
        nativeDraft="native-result: forty-three";
    }
    @Test public void controlledDemoAuthorizationAndEvidenceGates() throws Exception {
        delivered=false;
        int before=submissions.get();
        String request=UUID.randomUUID().toString();
        String payload="{\"text\":\"compute 17 + 26\",\"requestId\":\""+request+"\"}";
        for(int i=0;i<2;i++) mvc.perform(post("/api/chat/leader").session(session(owner))
            .contentType("application/json").content(payload)).andExpect(status().isOk())
            .andExpect(content().string(org.hamcrest.CoreMatchers.containsString("\"code\":0")));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM native_vika_order WHERE request_id=?",Integer.class,request).intValue());
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM leader_chat_turn WHERE request_id=?",Integer.class,request).intValue());
        int id=db.queryForObject("SELECT platform_task_id FROM native_vika_order WHERE request_id=?",Integer.class,request);
        mvc.perform(post("/api/chat/leader").session(session(owner)).contentType("application/json")
            .content(payload.replace("compute 17 + 26","different content"))).andExpect(content().string(org.hamcrest.CoreMatchers.containsString("\"code\":1")));
        mvc.perform(get("/api/tasks/"+id).session(session(other))).andExpect(status().isForbidden());
        mvc.perform(get("/api/tasks").session(session(other))).andExpect(status().isForbidden());
        mvc.perform(get("/api/knowledge").session(session(other))).andExpect(status().isForbidden());
        mvc.perform(post("/api/tasks/"+id+"/status").session(session(other)).contentType("application/json")
            .content("{\"action\":\"审核通过\"}")).andExpect(status().isForbidden());
        VikaNativeWorkOrderService work=root.getBean(VikaNativeWorkOrderService.class);
        work.synchronize();
        assertEquals(before+1,submissions.get());
        assertEquals("delivery-unconfirmed",db.queryForObject("SELECT stage FROM native_vika_order WHERE platform_task_id=?",String.class,id));
        assertEquals("待核对",db.queryForObject("SELECT status FROM task WHERE id=?",String.class,id));
        assertNull(db.queryForObject("SELECT deliverable FROM task WHERE id=?",String.class,id));
        String snapshot=(String)work.evidence(id,owner.getId()).get("snapshot");
        assertFalse(chatReply(request).contains("native-result"));
        nativeReportTaskId="t2";
        db.update("UPDATE native_vika_order SET next_poll_at=0 WHERE platform_task_id=?",id);
        work.synchronize();
        assertFalse(chatReply(request).contains("native-result"));
        nativeReportTaskId="t1";
        db.update("UPDATE native_vika_order SET next_poll_at=0 WHERE platform_task_id=?",id);
        work.synchronize();
        assertTrue(chatReply(request).contains("native-result: forty-three"));
        nativeDraft="\u3000 ";
        db.update("UPDATE native_vika_order SET next_poll_at=0 WHERE platform_task_id=?",id);
        work.synchronize();
        assertTrue(chatReply(request).contains("native-summary: forty-three"));
        assertEquals("delivery-unconfirmed",db.queryForObject(
            "SELECT stage FROM native_vika_order WHERE platform_task_id=?",String.class,id));
        assertNull(db.queryForObject("SELECT deliverable FROM task WHERE id=?",String.class,id));
        assertEquals(snapshot,work.evidence(id,owner.getId()).get("snapshot"));
        try { work.confirmDelivery(id,owner.getId(),snapshot,Collections.singletonList("final-key"),true);fail("missing receipt accepted"); }
        catch(com.auv.dep.common.TaskStateException | com.auv.dep.common.TaskInputException expected) { }
        delivered=true;
        db.update("UPDATE native_vika_order SET next_poll_at=0 WHERE platform_task_id=?",id);
        work.synchronize();
        assertEquals(before+1,submissions.get());
        String latest=(String)work.evidence(id,owner.getId()).get("snapshot");
        assertNotEquals(snapshot,latest);
        try { work.confirmDelivery(id,owner.getId(),snapshot,Collections.singletonList("final-key"),true);fail("stale observation accepted"); }
        catch(com.auv.dep.common.TaskStateException expected) { }
        work.confirmDelivery(id,owner.getId(),latest,Collections.singletonList("final-key"),true);
        String confirmation=db.queryForObject("SELECT confirmation FROM native_vika_order WHERE platform_task_id=?",String.class,id);
        assertEquals("owner-attestation",JSON.readTree(confirmation).path("type").asText());
        assertEquals("final-key",JSON.readTree(confirmation).path("receiptKeys").get(0).asText());
        assertEquals("待审核",db.queryForObject("SELECT status FROM task WHERE id=?",String.class,id));
        assertEquals("43",db.queryForObject("SELECT deliverable FROM task WHERE id=?",String.class,id));
        assertEquals(owner.getId(),db.queryForObject("SELECT space_id FROM task WHERE id=?",Integer.class,id));
        assertTrue("native observation and owner attestation steps use the task space",
                db.queryForObject("SELECT COUNT(*) FROM task_step WHERE task_id=? AND space_id=?",
                        Integer.class,id,owner.getId()) >= 2);
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM task_step"
                        + " WHERE task_id=? AND (space_id IS NULL OR space_id<>?)",Integer.class,
                id,owner.getId()).intValue());
        mvc.perform(post("/api/tasks/"+id+"/status").session(session(owner)).contentType("application/json")
            .content("{\"action\":\"审核通过\"}")).andExpect(content().string(org.hamcrest.CoreMatchers.containsString("\"code\":0")));
        assertEquals("已完成",db.queryForObject("SELECT status FROM task WHERE id=?",String.class,id));
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM performance_record WHERE task_id=?",Integer.class,id).intValue());
    }
    private static String chatReply(String request) {
        return db.queryForObject("SELECT reply FROM leader_chat_turn WHERE request_id=?",String.class,request);
    }
    @Test public void fairSchedulingAndBindingChange() {
        VikaNativeWorkOrderService work=root.getBean(VikaNativeWorkOrderService.class);
        java.util.List<Integer> ids=new ArrayList<>();
        try {
            for(int i=0;i<23;i++) {
                com.auv.dep.entity.Task draft=new com.auv.dep.entity.Task();
                draft.setTitle(i==0?"bad transport":"queue-"+i);
                draft.setContent("synthetic task");draft.setPriority("中");
                ids.add(work.enqueue(draft,owner.getId(),UUID.randomUUID().toString(),false).getId());
            }
            for(int i=0;i<4;i++) work.synchronize();
            assertEquals("reconciliation-required",db.queryForObject("SELECT stage FROM native_vika_order WHERE platform_task_id=?",String.class,ids.get(0)));
            for(int i=1;i<ids.size();i++)
                assertNotEquals("pending",db.queryForObject("SELECT stage FROM native_vika_order WHERE platform_task_id=?",String.class,ids.get(i)));
            com.auv.dep.entity.Task draft=new com.auv.dep.entity.Task();draft.setTitle("generation change");draft.setContent("test");draft.setPriority("中");
            int id=work.enqueue(draft,owner.getId(),UUID.randomUUID().toString(),false).getId();
            ids.add(id);
            int before=submissions.get();
            currentBinding="bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
            work.synchronize();
            assertEquals("reconciliation-required",db.queryForObject("SELECT stage FROM native_vika_order WHERE platform_task_id=?",String.class,id));
            assertEquals(before,submissions.get());
        } finally {
            currentBinding=BINDING;
            for(Integer id:ids) {
                db.update("DELETE FROM native_vika_order WHERE platform_task_id=?",id);
                db.update("DELETE FROM task_step WHERE task_id=?",id);
                db.update("DELETE FROM task WHERE id=?",id);
            }
        }
    }
}
