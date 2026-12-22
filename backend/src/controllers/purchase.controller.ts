import { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/asyncHandler';
import * as purchaseService from '../services/purchase.service';
import { closeLotAndBroadcast } from '../services/realtime.service';

export const mine = asyncHandler(async (req: Request, res: Response) => {
  const purchases = await purchaseService.listMyPurchases(req.user!.userId);
  res.json({ purchases });
});

export const myOffers = asyncHandler(async (req: Request, res: Response) => {
  const offers = await purchaseService.listMyActiveOffers(req.user!.userId);
  res.json({ offers });
});

// monto (opcional): el precio que el martillero vio al confirmar
const closeLotSchema = z.object({ monto: z.number().nonnegative().optional() });

export const closeLot = asyncHandler(async (req: Request, res: Response) => {
  const { monto: montoEsperado } = closeLotSchema.parse(req.body ?? {});
  const purchase = await closeLotAndBroadcast(req.params.lotId, montoEsperado);
  res.status(201).json({ purchase });
});
