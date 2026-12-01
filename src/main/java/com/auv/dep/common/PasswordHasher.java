package com.auv.dep.common;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * 密码哈希（Issue #47；参数与格式口径经 PR #76 维护者 CR 修订）：
 * PBKDF2WithHmacSHA256，JDK 自带实现，不引新依赖。
 *
 * 选型说明：BCrypt 需要新增依赖（jBCrypt/spring-security-crypto），本项目依赖离线预置、
 * 从严控制；PBKDF2 是 JDK {@link SecretKeyFactory} 原生支持的慢哈希，
 * 与 BCrypt 同属「加盐 + 可调代价」方案。存储格式：
 * {@code pbkdf2$<迭代次数>$<Base64 盐>$<Base64 哈希>}，长 83 字符，
 * 在 sys_user.password 的 VARCHAR(100) 内。
 *
 * 参数口径：新哈希迭代次数 600_000，对齐 OWASP Password Storage Cheat Sheet
 * 对 PBKDF2-HMAC-SHA256 的现行推荐值（早先版本曾用 100_000，不再声称符合现行推荐；
 * 存量 100_000 次的哈希仍在 verify 可接受范围内、继续可验）。
 *
 * 格式判定（迁移策略，CR P1）：{@link #isHashed} 是严格判定——必须恰好四段、
 * 迭代次数在 [1, {@value #MAX_VERIFY_ITERATIONS}] 内、盐 Base64 解码后
 * [{@value #MIN_SALT_BYTES}, {@value #MAX_SALT_BYTES}] 字节、哈希解码后
 * [{@value #MIN_HASH_BYTES}, {@value #MAX_HASH_BYTES}] 字节。以 {@code pbkdf2$} 开头
 * 但不满足严格格式的存量值一律按明文处理（登录走明文比对 + CAS 透明升级，
 * 启动迁移按明文升级），不会把这类账号锁死。
 *
 * verify 防护：先严格解析再派生，迭代数与盐/哈希长度均有上限，
 * 恶意构造的存储串不能以超大迭代数拖垮 CPU。
 */
public final class PasswordHasher {

    public static final String PREFIX = "pbkdf2$";
    private static final int ITERATIONS = 600_000;
    /** verify 可接受的迭代数上限（防恶意构造参数 DoS）；高于现行推荐，留足前向余量 */
    static final int MAX_VERIFY_ITERATIONS = 2_000_000;
    static final int MIN_SALT_BYTES = 8;
    static final int MAX_SALT_BYTES = 64;
    static final int MIN_HASH_BYTES = 16;
    static final int MAX_HASH_BYTES = 64;
    private static final int SALT_BYTES = 16;
    private static final int KEY_BITS = 256;

    private static final SecureRandom RANDOM = new SecureRandom();

    private PasswordHasher() {}

    /** 生成带随机盐的哈希串（当前参数：600_000 次迭代） */
    public static String hash(String rawPassword) {
        byte[] salt = new byte[SALT_BYTES];
        RANDOM.nextBytes(salt);
        byte[] dk = derive(rawPassword, salt, ITERATIONS);
        Base64.Encoder enc = Base64.getEncoder();
        return PREFIX + ITERATIONS + "$" + enc.encodeToString(salt) + "$" + enc.encodeToString(dk);
    }

    /** 指定盐与迭代次数的确定性哈希（种子数据预计算用，运行时不走此入口） */
    public static String hashWithSalt(String rawPassword, byte[] salt, int iterations) {
        byte[] dk = derive(rawPassword, salt, iterations);
        Base64.Encoder enc = Base64.getEncoder();
        return PREFIX + iterations + "$" + enc.encodeToString(salt) + "$" + enc.encodeToString(dk);
    }

    /**
     * 严格格式判定：是否已是本方案的合法哈希串。
     * 以 pbkdf2$ 开头但格式不合法的值返回 false，按明文处理（见类注释的迁移策略）。
     */
    public static boolean isHashed(String stored) {
        return parse(stored) != null;
    }

    /** 常量时间比对校验；stored 不是严格哈希格式时返回 false（明文比对由调用方在迁移路径显式处理） */
    public static boolean verify(String rawPassword, String stored) {
        if (rawPassword == null) {
            return false;
        }
        Parsed parsed = parse(stored);
        if (parsed == null) {
            return false;
        }
        byte[] actual = derive(rawPassword, parsed.salt, parsed.iterations);
        return MessageDigest.isEqual(parsed.hash, actual);
    }

    /** 口令与存储值的统一匹配：合法哈希走 verify，其余按明文比对 */
    public static boolean matches(String rawPassword, String stored) {
        if (rawPassword == null || stored == null) {
            return false;
        }
        if (isHashed(stored)) {
            return verify(rawPassword, stored);
        }
        return MessageDigest.isEqual(
                rawPassword.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                stored.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private static final class Parsed {
        final int iterations;
        final byte[] salt;
        final byte[] hash;

        Parsed(int iterations, byte[] salt, byte[] hash) {
            this.iterations = iterations;
            this.salt = salt;
            this.hash = hash;
        }
    }

    /** 严格解析：任何一段不合规都返回 null（调用方据此按明文/拒绝处理），且在派生前完成全部上限检查 */
    private static Parsed parse(String stored) {
        if (stored == null || !stored.startsWith(PREFIX)) {
            return null;
        }
        try {
            String[] parts = stored.split("\\$", -1);
            if (parts.length != 4 || !"pbkdf2".equals(parts[0])) {
                return null;
            }
            int iterations = Integer.parseInt(parts[1]);
            if (iterations < 1 || iterations > MAX_VERIFY_ITERATIONS) {
                return null;
            }
            byte[] salt = Base64.getDecoder().decode(parts[2]);
            if (salt.length < MIN_SALT_BYTES || salt.length > MAX_SALT_BYTES) {
                return null;
            }
            byte[] hash = Base64.getDecoder().decode(parts[3]);
            if (hash.length < MIN_HASH_BYTES || hash.length > MAX_HASH_BYTES) {
                return null;
            }
            return new Parsed(iterations, salt, hash);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static byte[] derive(String rawPassword, byte[] salt, int iterations) {
        try {
            PBEKeySpec spec = new PBEKeySpec(rawPassword.toCharArray(), salt, iterations, KEY_BITS);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (Exception e) {
            throw new IllegalStateException("PBKDF2 派生失败", e);
        }
    }
}
