import { Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';

interface InMemoryEntry { value: any; expiresAt: number }

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  private redis: Redis | null = null;
  private memory: Record<string, InMemoryEntry> = {};

  constructor() {
    const host = process.env.REDIS_HOST;
    const port = process.env.REDIS_PORT ? parseInt(process.env.REDIS_PORT, 10) : undefined;

    if (host && port) {
      try {
        this.redis = new Redis({ host, port, lazyConnect: true });
        this.redis.connect().catch(err => {
          this.logger.warn(`Redis connection failed, falling back to in-memory cache: ${err.message}`);
          this.redis = null;
        });
      } catch (e: any) {
        this.logger.warn(`Redis init error, using in-memory: ${e.message}`);
        this.redis = null;
      }
    } else {
      this.logger.log('REDIS_HOST/PORT not set – using in-memory cache');
    }
  }

  // Unified set
  async set(key: string, value: any, ttlSeconds = 300): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
        return;
      } catch (err: any) {
        this.logger.error(`Redis set failed for key ${key}: ${err.message}`);
      }
    }
    const expiresAt = Date.now() + ttlSeconds * 1000;
    this.memory[key] = { value, expiresAt };
  }

  async get<T>(key: string): Promise<T | null> {
    if (this.redis) {
      try {
        const raw = await this.redis.get(key);
        return raw ? JSON.parse(raw) as T : null;
      } catch (err: any) {
        this.logger.error(`Redis get failed for key ${key}: ${err.message}`);
      }
    }
    const entry = this.memory[key];
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      delete this.memory[key];
      return null;
    }
    return entry.value as T;
  }

  async delete(key: string): Promise<boolean> {
    if (this.redis) {
      try {
        const res = await this.redis.del(key);
        return res > 0;
      } catch (err: any) {
        this.logger.error(`Redis delete failed for key ${key}: ${err.message}`);
      }
    }
    const exists = key in this.memory;
    if (exists) delete this.memory[key];
    return exists;
  }

  async clear(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.flushdb();
        return;
      } catch (err: any) {
        this.logger.error(`Redis clear failed: ${err.message}`);
      }
    }
    this.memory = {};
  }

  async has(key: string): Promise<boolean> {
    if (this.redis) {
      try {
        const exists = await this.redis.exists(key);
        return exists === 1;
      } catch (err: any) {
        this.logger.error(`Redis exists failed for key ${key}: ${err.message}`);
      }
    }
    const entry = this.memory[key];
    if (!entry) return false;
    if (entry.expiresAt < Date.now()) {
      delete this.memory[key];
      return false;
    }
    return true;
  }

  async setMultiple(pairs: Record<string, any>, ttlSeconds = 300): Promise<void> {
    if (this.redis) {
      const pipeline = this.redis.pipeline();
      Object.entries(pairs).forEach(([k, v]) => pipeline.set(k, JSON.stringify(v), 'EX', ttlSeconds));
      try {
        await pipeline.exec();
        return;
      } catch (err: any) {
        this.logger.error(`Redis setMultiple failed: ${err.message}`);
      }
    }
    const expiresAt = Date.now() + ttlSeconds * 1000;
    Object.entries(pairs).forEach(([k, v]) => {
      this.memory[k] = { value: v, expiresAt };
    });
  }

  async getMultiple<T>(keys: string[]): Promise<Record<string, T | null>> {
    const result: Record<string, T | null> = {};
    if (this.redis) {
      try {
        const values = await this.redis.mget(...keys);
        keys.forEach((k, i) => {
          const raw = values[i];
          result[k] = raw ? JSON.parse(raw) as T : null;
        });
        return result;
      } catch (err: any) {
        this.logger.error(`Redis getMultiple failed: ${err.message}`);
      }
    }
    keys.forEach(k => {
      const entry = this.memory[k];
      result[k] = entry && entry.expiresAt > Date.now() ? entry.value as T : null;
    });
    return result;
  }

  async increment(key: string, amount = 1): Promise<number> {
    if (this.redis) {
      try {
        const val = await this.redis.incrby(key, amount);
        // Set default TTL if new key
        const ttl = await this.redis.ttl(key);
        if (ttl < 0) await this.redis.expire(key, 300);
        return val;
      } catch (err: any) {
        this.logger.error(`Redis increment failed for key ${key}: ${err.message}`);
      }
    }
    const current = this.memory[key]?.value || 0;
    const newValue = current + amount;
    this.memory[key] = { value: newValue, expiresAt: Date.now() + 300 * 1000 };
    return newValue;
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    if (this.redis) {
      try {
        const res = await this.redis.expire(key, ttlSeconds);
        return res === 1;
      } catch (err: any) {
        this.logger.error(`Redis expire failed for key ${key}: ${err.message}`);
      }
    }
    if (key in this.memory) {
      this.memory[key].expiresAt = Date.now() + ttlSeconds * 1000;
      return true;
    }
    return false;
  }

  async getTtl(key: string): Promise<number> {
    if (this.redis) {
      try {
        const ttl = await this.redis.ttl(key);
        return ttl;
      } catch (err: any) {
        this.logger.error(`Redis ttl failed for key ${key}: ${err.message}`);
      }
    }
    const entry = this.memory[key];
    if (!entry) return -1;
    return Math.max(0, Math.floor((entry.expiresAt - Date.now()) / 1000));
  }
}