import { Controller, Get, Post, Body, Patch, Param, Delete, UseGuards, Query, HttpException, HttpStatus, UseInterceptors } from '@nestjs/common';
import { TasksService } from './tasks.service';
import { CreateTaskDto } from './dto/create-task.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { TaskStatus } from './enums/task-status.enum';
import { TaskPriority } from './enums/task-priority.enum';
import { RateLimitGuard } from '../../common/guards/rate-limit.guard';
import { RateLimit } from '../../common/decorators/rate-limit.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';

@ApiTags('tasks')
@Controller('tasks')
@UseGuards(JwtAuthGuard, RolesGuard, RateLimitGuard)
@RateLimit({ limit: 100, windowMs: 60000 })
@ApiBearerAuth()
export class TasksController {
  constructor(
    private readonly tasksService: TasksService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Create a new task' })
  create(@Body() createTaskDto: CreateTaskDto) {
    return this.tasksService.create(createTaskDto);
  }

  @Get()
  @ApiOperation({ summary: 'Find all tasks with optional filtering and pagination' })
  @ApiQuery({ name: 'status', required: false, enum: TaskStatus })
  @ApiQuery({ name: 'priority', required: false, enum: TaskPriority })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async findAll(
    @Query('status') status?: TaskStatus,
    @Query('priority') priority?: TaskPriority,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    // Validate pagination parameters
    if (page && page < 1) {
      throw new HttpException('Page must be greater than 0', HttpStatus.BAD_REQUEST);
    }
    if (limit && limit < 1) {
      throw new HttpException('Limit must be greater than 0', HttpStatus.BAD_REQUEST);
    }
    if (limit && limit > 100) {
      throw new HttpException('Limit cannot exceed 100', HttpStatus.BAD_REQUEST);
    }

    const result = await this.tasksService.findAll({
      status,
      priority,
      page: page || 1,
      limit: limit || 10,
    });

    return {
      data: result.data,
      pagination: {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: Math.ceil(result.total / (result.limit || 10)),
      },
    };
  }

  @Get('stats')
  @ApiOperation({ summary: 'Get task statistics' })
  @Roles('admin') // Only admins can see stats
  async getStats() {
    return this.tasksService.getStats();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Find a task by ID' })
  async findOne(@Param('id') id: string) {
    return this.tasksService.findOne(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a task' })
  update(@Param('id') id: string, @Body() updateTaskDto: UpdateTaskDto) {
    return this.tasksService.update(id, updateTaskDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a task' })
  @Roles('admin') // Only admins can delete tasks
  remove(@Param('id') id: string) {
    return this.tasksService.remove(id);
  }

  @Post('batch')
  @ApiOperation({ summary: 'Batch process multiple tasks' })
  @Roles('admin') // Only admins can batch process
  async batchProcess(@Body() operations: { taskIds: string[], action: string, updates?: Partial<UpdateTaskDto> }) {
    const { taskIds, action, updates } = operations;

    if (!taskIds || !Array.isArray(taskIds) || taskIds.length === 0) {
      throw new HttpException('taskIds must be a non-empty array', HttpStatus.BAD_REQUEST);
    }

    if (taskIds.length > 100) {
      throw new HttpException('Cannot process more than 100 tasks at once', HttpStatus.BAD_REQUEST);
    }

    const results = [];

    try {
      switch (action) {
        case 'complete':
          const completedTasks = await this.tasksService.batchUpdate(taskIds, { status: TaskStatus.COMPLETED });
          results.push(...completedTasks.map(task => ({ taskId: task.id, success: true, action })));
          break;
        case 'delete':
          await this.tasksService.batchDelete(taskIds);
          results.push(...taskIds.map(taskId => ({ taskId, success: true, action })));
          break;
        case 'update':
          if (!updates) {
            throw new HttpException('Updates required for update action', HttpStatus.BAD_REQUEST);
          }
          const updatedTasks = await this.tasksService.batchUpdate(taskIds, updates);
          results.push(...updatedTasks.map(task => ({ taskId: task.id, success: true, action })));
          break;
        default:
          throw new HttpException(`Unknown action: ${action}`, HttpStatus.BAD_REQUEST);
      }
    } catch (error) {
      // If batch operation fails, all fail
      results.push(...taskIds.map(taskId => ({
        taskId,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      })));
    }

    return {
      results,
      summary: {
        total: taskIds.length,
        successful: results.filter(r => r.success).length,
        failed: results.filter(r => !r.success).length,
      }
    };
  }
} 