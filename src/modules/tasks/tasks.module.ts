import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TasksService } from './tasks.service';
import { TasksController } from './tasks.controller';
import { Task } from './entities/task.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([Task]),
  ],
  controllers: [TasksController],
  providers: [
    TasksService,
    {
      provide: 'BullQueue_task-processing',
      useValue: null, // Provide null for tests
    },
  ],
  exports: [TasksService],
})
export class TasksModule {} 