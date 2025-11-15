import { Injectable, CanActivate, ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RATE_LIMIT_KEY, RateLimitOptions } from '../decorators/rate-limit.decorator';

// In-memory fallback store; in production we could place this into Redis for multi-instance correctness
const requestRecords: Record<string, { count: number; resetTime: number }> = {};

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const ip = this.getClientIp(request);

    // Prefer route-level metadata; fall back to defaults
    const meta = this.reflector.getAllAndOverride<RateLimitOptions>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const rateLimit: RateLimitOptions = meta || { limit: 100, windowMs: 60000 };

    return this.handleRateLimit(ip, rateLimit);
  }

  private async handleRateLimit(ip: string, rateLimit: RateLimitOptions): Promise<boolean> {
    const now = Date.now();
    const windowStart = now - rateLimit.windowMs;

    // Clean up expired entries periodically
    if (!requestRecords[ip] || requestRecords[ip].resetTime < now) {
      requestRecords[ip] = { count: 0, resetTime: now + rateLimit.windowMs };
    }

    // Reset if window has passed
    if (requestRecords[ip].resetTime <= now) {
      requestRecords[ip] = { count: 0, resetTime: now + rateLimit.windowMs };
    }

    if (requestRecords[ip].count >= rateLimit.limit) {
      const resetTime = new Date(requestRecords[ip].resetTime);
      throw new HttpException({
        status: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Rate limit exceeded. Maximum ${rateLimit.limit} requests per ${rateLimit.windowMs / 1000} seconds.`,
        limit: rateLimit.limit,
        remaining: 0,
        resetTime: resetTime.toISOString(),
      }, HttpStatus.TOO_MANY_REQUESTS);
    }

    requestRecords[ip].count++;
    return true;
  }

  private getClientIp(request: any): string {
    return (
      request.headers['x-forwarded-for']?.split(',')[0] ||
      request.headers['x-real-ip'] ||
      request.connection?.remoteAddress ||
      request.socket?.remoteAddress ||
      request.ip ||
      'unknown'
    ).replace(/^::ffff:/, '');
  }
}

// Legacy helper removed: use the RateLimit decorator in rate-limit.decorator.ts directly