import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor } from '../../common/actor';
import { ZodPipe, zDate, zId } from '../../common/zod.pipe';
import { ReportsService } from './reports.service';

const dailyQuery = z.object({ date: zDate.optional(), outletId: zId.optional() });
const breakdownQuery = z.object({ from: zDate.optional(), to: zDate.optional(), outletId: zId.optional() });
const trendQuery = z.object({ days: z.coerce.number().int().min(1).max(92).default(7), outletId: zId.optional() });

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('daily')
  daily(@CurrentActor() actor: Actor, @Query(new ZodPipe(dailyQuery)) q: z.infer<typeof dailyQuery>) {
    return this.reports.daily(actor, q);
  }

  /** Product-, cashier-, outlet- and payment-method-wise sales for a date range. */
  @Get('sales-breakdown')
  breakdown(@CurrentActor() actor: Actor, @Query(new ZodPipe(breakdownQuery)) q: z.infer<typeof breakdownQuery>) {
    return this.reports.salesBreakdown(actor, q);
  }

  @Get('sales-trend')
  trend(@CurrentActor() actor: Actor, @Query(new ZodPipe(trendQuery)) q: z.infer<typeof trendQuery>) {
    return this.reports.salesTrend(actor, q);
  }
}
