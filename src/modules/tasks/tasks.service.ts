import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager } from 'typeorm';
import { Task } from './entities/task.entity';
import { CreateTaskDto } from './dto/create-task.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { TaskStatus } from './enums/task-status.enum';
import { TaskPriority } from './enums/task-priority.enum';

@Injectable()
export class TasksService {
  constructor(
    @InjectRepository(Task)
    private tasksRepository: Repository<Task>,
    @InjectQueue('task-processing')
    private taskQueue: Queue | null,
    private dataSource: DataSource,
  ) {}

  async create(createTaskDto: CreateTaskDto): Promise<Task> {
    // Use transaction for atomicity
    return await this.dataSource.transaction(async (manager) => {
      const task = manager.create(Task, createTaskDto);
      const savedTask = await manager.save(Task, task);

      // Add to queue with error handling
      try {
        if (this.taskQueue) {
          await this.taskQueue.add('task-status-update', {
            taskId: savedTask.id,
            status: savedTask.status,
          });
        }
      } catch (error) {
        // Log error but don't fail the transaction
        console.error('Failed to add task to queue:', error);
      }

      return savedTask;
    });
  }

  async findAll(options?: {
    status?: TaskStatus;
    priority?: TaskPriority;
    page?: number;
    limit?: number;
    userId?: string;
  }): Promise<{ data: Task[]; total: number; page?: number; limit?: number }> {
    const queryBuilder = this.tasksRepository.createQueryBuilder('task')
      .leftJoinAndSelect('task.user', 'user');

    if (options?.status) {
      queryBuilder.andWhere('task.status = :status', { status: options.status });
    }

    if (options?.priority) {
      queryBuilder.andWhere('task.priority = :priority', { priority: options.priority });
    }

    if (options?.userId) {
      queryBuilder.andWhere('task.userId = :userId', { userId: options.userId });
    }

    if (options?.page && options?.limit) {
      queryBuilder
        .skip((options.page - 1) * options.limit)
        .take(options.limit);
    }

    const [data, total] = await queryBuilder.getManyAndCount();

    return {
      data,
      total,
      page: options?.page,
      limit: options?.limit,
    };
  }

  async findOne(id: string): Promise<Task> {
    const task = await this.tasksRepository.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!task) {
      throw new NotFoundException(`Task with ID ${id} not found`);
    }

    return task;
  }

  async update(id: string, updateTaskDto: UpdateTaskDto): Promise<Task> {
    return await this.dataSource.transaction(async (manager) => {
      const task = await manager.findOne(Task, {
        where: { id },
        relations: ['user'],
      });

      if (!task) {
        throw new NotFoundException(`Task with ID ${id} not found`);
      }

      const originalStatus = task.status;

      // Update fields
      Object.assign(task, updateTaskDto);

      const updatedTask = await manager.save(Task, task);

      // Add to queue if status changed
      if (originalStatus !== updatedTask.status) {
        try {
          if (this.taskQueue) {
            await this.taskQueue.add('task-status-update', {
              taskId: updatedTask.id,
              status: updatedTask.status,
            });
          }
        } catch (error) {
          console.error('Failed to add status update to queue:', error);
        }
      }

      return updatedTask;
    });
  }

  async remove(id: string): Promise<void> {
    const result = await this.tasksRepository.delete(id);
    if (result.affected === 0) {
      throw new NotFoundException(`Task with ID ${id} not found`);
    }
  }

  async findByStatus(status: TaskStatus): Promise<Task[]> {
    return this.tasksRepository.find({
      where: { status },
      relations: ['user'],
    });
  }

  async updateStatus(id: string, status: string): Promise<Task> {
    return await this.dataSource.transaction(async (manager) => {
      const task = await manager.findOne(Task, { where: { id } });
      if (!task) {
        throw new NotFoundException(`Task with ID ${id} not found`);
      }

      task.status = status as any;
      return manager.save(Task, task);
    });
  }

  async getStats(): Promise<{
    total: number;
    completed: number;
    inProgress: number;
    pending: number;
    highPriority: number;
  }> {
    const stats = await this.tasksRepository
      .createQueryBuilder('task')
      .select([
        'COUNT(*) as total',
        'SUM(CASE WHEN status = :completed THEN 1 ELSE 0 END) as completed',
        'SUM(CASE WHEN status = :inProgress THEN 1 ELSE 0 END) as inProgress',
        'SUM(CASE WHEN status = :pending THEN 1 ELSE 0 END) as pending',
        'SUM(CASE WHEN priority = :high THEN 1 ELSE 0 END) as highPriority',
      ])
      .setParameters({
        completed: TaskStatus.COMPLETED,
        inProgress: TaskStatus.IN_PROGRESS,
        pending: TaskStatus.PENDING,
        high: TaskPriority.HIGH,
      })
      .getRawOne();

    return {
      total: parseInt(stats.total),
      completed: parseInt(stats.completed),
      inProgress: parseInt(stats.inProgress),
      pending: parseInt(stats.pending),
      highPriority: parseInt(stats.highPriority),
    };
  }

  async batchUpdate(taskIds: string[], updates: Partial<Task>): Promise<Task[]> {
    return await this.dataSource.transaction(async (manager) => {
      const tasks = await manager.find(Task, {
        where: taskIds.map(id => ({ id })),
      });

      if (tasks.length !== taskIds.length) {
        throw new NotFoundException('Some tasks not found');
      }

      const updatedTasks: Task[] = [];
      for (const task of tasks) {
        Object.assign(task, updates);
        updatedTasks.push(await manager.save(Task, task));
      }

      return updatedTasks;
    });
  }

  async batchDelete(taskIds: string[]): Promise<void> {
    await this.tasksRepository.delete(taskIds);
  }
}
