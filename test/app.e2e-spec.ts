import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import request from 'supertest';
import { UsersModule } from '../src/modules/users/users.module';
import { TasksModule } from '../src/modules/tasks/tasks.module';
import { AuthModule } from '../src/modules/auth/auth.module';
import { HealthModule } from '../src/modules/health/health.module';
import appConfig from '../src/config/app.config';
import databaseConfig from '../src/config/database.config';
import jwtConfig from '../src/config/jwt.config';
import redisConfig from '../src/config/bull.config';

jest.setTimeout(600000);

describe('TaskFlow API (e2e)', () => {
  let app: INestApplication;
  let authToken: string;
  let userId: string;
  let taskId: string;
  const testEmail = `test-${Date.now()}@example.com`;
  const taskTestEmail = `tasktest-${Date.now()}@example.com`;
  const otherUserEmail = `other-${Date.now()}@example.com`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: '.env',
          load: [appConfig, databaseConfig, jwtConfig, redisConfig],
        }),
        TypeOrmModule.forRootAsync({
          imports: [ConfigModule],
          inject: [ConfigService],
          useFactory: (configService: ConfigService) => ({
            type: 'postgres',
            host: configService.get('database.host'),
            port: configService.get('database.port'),
            username: configService.get('database.username'),
            password: configService.get('database.password'),
            database: configService.get('database.database'),
            entities: [__dirname + '/../src/**/*.entity{.ts,.js}'],
            synchronize: true, // Use synchronize for tests
            logging: false,
          }),
        }),
        UsersModule,
        TasksModule,
        AuthModule,
        HealthModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();

    // Apply the same pipes used in the main application
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
        transformOptions: {
          enableImplicitConversion: true,
        },
      }),
    );

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Authentication', () => {
    it('/auth/register (POST) - should register a new user', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: testEmail,
          password: 'password123',
          name: 'Test User',
        });
      
      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty('access_token');
      expect(response.body).toHaveProperty('user');
      expect(response.body.user.email).toBe(testEmail);
      authToken = response.body.access_token;
      userId = response.body.user.id;
    });

    it('/auth/login (POST) - should login existing user', () => {
      return request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: testEmail,
          password: 'password123',
        })
        .expect(200)
        .expect((res) => {
          expect(res.body).toHaveProperty('access_token');
          expect(res.body).toHaveProperty('user');
          authToken = res.body.access_token;
        });
    });

    it('/auth/login (POST) - should fail with wrong password', () => {
      return request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: testEmail,
          password: 'wrongpassword',
        })
        .expect(401);
    });
  });

  describe('Tasks (Protected Routes)', () => {
    beforeEach(async () => {
      // Ensure we have a logged in user
      if (!authToken) {
        const registerResponse = await request(app.getHttpServer())
          .post('/auth/register')
          .send({
            email: taskTestEmail,
            password: 'password123',
            name: 'Task Test User',
          });

        authToken = registerResponse.body.access_token;
        userId = registerResponse.body.user.id;
      }
    });

    it('/tasks (POST) - should create a new task', () => {
      return request(app.getHttpServer())
        .post('/tasks')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          title: 'Test Task',
          description: 'This is a test task',
          priority: 'HIGH',
          dueDate: '2024-12-31',
        })
        .expect(201)
        .expect((res) => {
          expect(res.body).toHaveProperty('id');
          expect(res.body.title).toBe('Test Task');
          expect(res.body.status).toBe('PENDING');
          expect(res.body.priority).toBe('HIGH');
          taskId = res.body.id;
        });
    });

    it('/tasks (GET) - should get user tasks', () => {
      return request(app.getHttpServer())
        .get('/tasks')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200)
        .expect((res) => {
          expect(Array.isArray(res.body.data)).toBe(true);
          expect(res.body.data.length).toBeGreaterThan(0);
          expect(res.body).toHaveProperty('pagination');
        });
    });

    it('/tasks/:id (GET) - should get specific task', () => {
      return request(app.getHttpServer())
        .get(`/tasks/${taskId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200)
        .expect((res) => {
          expect(res.body.id).toBe(taskId);
          expect(res.body.title).toBe('Test Task');
        });
    });

    it('/tasks/:id (PATCH) - should update task', () => {
      return request(app.getHttpServer())
        .patch(`/tasks/${taskId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          status: 'IN_PROGRESS',
          title: 'Updated Test Task',
        })
        .expect(200)
        .expect((res) => {
          expect(res.body.status).toBe('IN_PROGRESS');
          expect(res.body.title).toBe('Updated Test Task');
        });
    });

    it('/tasks/:id (DELETE) - should delete task', () => {
      return request(app.getHttpServer())
        .delete(`/tasks/${taskId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);
    });

    it('/tasks/:id (GET) - should return 404 for deleted task', () => {
      return request(app.getHttpServer())
        .get(`/tasks/${taskId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);
    });
  });

  describe('Authorization', () => {
    let otherUserToken: string;
    let otherUserTaskId: string;
    let testUserToken: string;

    beforeAll(async () => {
      // Create test user
      const testUserResponse = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: `test-user-${Date.now()}@example.com`,
          password: 'password123',
          name: 'Test User',
        });

      testUserToken = testUserResponse.body.access_token;

      // Create another user and their task
      const otherUserResponse = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: `other-user-${Date.now()}@example.com`,
          password: 'password123',
          name: 'Other User',
        });

      otherUserToken = otherUserResponse.body.access_token;

      const taskResponse = await request(app.getHttpServer())
        .post('/tasks')
        .set('Authorization', `Bearer ${otherUserToken}`)
        .send({
          title: 'Other User Task',
          description: 'This task belongs to another user',
        });

      otherUserTaskId = taskResponse.body.id;
    });

    it('should not allow access to other user tasks', () => {
      return request(app.getHttpServer())
        .get(`/tasks/${otherUserTaskId}`)
        .set('Authorization', `Bearer ${testUserToken}`)
        .expect(404);
    });

    it('should not allow updating other user tasks', () => {
      return request(app.getHttpServer())
        .patch(`/tasks/${otherUserTaskId}`)
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ title: 'Hacked Title' })
        .expect(404);
    });
  });

  describe('Health Check', () => {
    it('/health (GET) - should return health status', () => {
      return request(app.getHttpServer())
        .get('/health')
        .expect(200)
        .expect((res) => {
          expect(res.body).toHaveProperty('status');
          expect(res.body.status).toBe('ok');
        });
    });
  });

  describe('Error Handling', () => {
    it('should return 401 for protected routes without token', () => {
      return request(app.getHttpServer())
        .get('/tasks')
        .expect(401);
    });

    it('should return 400 for invalid task data', () => {
      return request(app.getHttpServer())
        .post('/tasks')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          title: '', // Invalid: empty title
          priority: 'INVALID_PRIORITY', // Invalid enum value
        })
        .expect(400);
    });
  });
});
