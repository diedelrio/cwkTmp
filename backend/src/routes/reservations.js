// backend/src/routes/reservations.js
const express = require('express');
const prisma = require('../prisma');
const { authRequired, requireAdmin } = require('../middlewares/auth');

const { isSharedSpaceType, effectiveCapacity } = require('../services/spaceCapacity');
const { countOverlappingReservations } = require('../services/reservationOccupancy');
const { computeReservationStatus } = require('../services/reservationStatus');

const reservationValidationService = require('../services/reservationValidationService');
const { validateAndBuildReservation, ReservationValidationError } = reservationValidationService;

const { notifyLimitExceeded } = require('../services/limitAlertService');
const {
  notifyReservationPendingApproval,
  notifyReservationApprovedToUser,
} = require('../services/alertNotificationService');

const router = express.Router();

/**
 * Decide el estado inicial de la reserva según rol y classify del usuario destino
 * (Se mantiene por compatibilidad; hoy usás computeReservationStatus)
 */
function resolveInitialStatus({ actorRole, targetUserClassify }) {
  if (actorRole === 'ADMIN') return 'ACTIVE';

  if (targetUserClassify === 'BAD') return 'BLOCKED';
  if (targetUserClassify === 'GOOD') return 'ACTIVE';

  // null o REGULAR
  return 'PENDING';
}

/* ------------------------------ ENDPOINTS ------------------------------ */

/**
 * GET /api/reservations/pending
 * Reservas pendientes (admin) — IMPORTANTE: antes de '/:id'
 */
router.get('/pending', authRequired, requireAdmin, async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const reservations = await prisma.reservation.findMany({
      where: { status: 'PENDING', date: { gte: today } },
      include: { user: true, space: true },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    res.json(reservations);
  } catch (err) {
    console.error('ERROR GET /reservations/pending', err);
    res.status(500).json({ message: 'Error al obtener reservas pendientes' });
  }
});

/**
 * PATCH /api/reservations/:id/approve
 */
router.patch('/:id/approve', authRequired, requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (Number.isNaN(id)) {
      return res.status(400).json({ message: 'ID de reserva inválido' });
    }

    const existing = await prisma.reservation.findUnique({
      where: { id },
      include: { user: true, space: true },
    });

    if (!existing) return res.status(404).json({ message: 'Reserva no encontrada' });
    if (existing.status !== 'PENDING') {
      return res.status(400).json({ message: 'Solo se pueden aprobar reservas pendientes' });
    }

    const updated = await prisma.reservation.update({
      where: { id },
      data: { status: 'ACTIVE' },
      include: { user: true, space: true },
    });

    try {
      await notifyReservationApprovedToUser({
        reservation: updated,
        user: updated.user,
        space: updated.space,
      });
    } catch (e) {
      console.error('No se pudo enviar email de reserva aprobada al usuario:', e);
    }

    return res.json({ message: 'Reserva aprobada', reservation: updated });
  } catch (err) {
    console.error('ERROR PATCH /reservations/:id/approve', err);
    return res.status(500).json({ message: 'Error al aprobar la reserva' });
  }
});

/**
 * PATCH /api/reservations/:id/reject
 */
router.patch('/:id/reject', authRequired, requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { reason } = req.body || {};

    if (Number.isNaN(id)) {
      return res.status(400).json({ message: 'ID de reserva inválido' });
    }

    const existing = await prisma.reservation.findUnique({
      where: { id },
      include: { user: true, space: true },
    });

    if (!existing) return res.status(404).json({ message: 'Reserva no encontrada' });
    if (existing.status !== 'PENDING') {
      return res.status(400).json({ message: 'Solo se pueden rechazar reservas pendientes' });
    }

    const updated = await prisma.reservation.update({
      where: { id },
      data: { status: 'REJECTED' },
      include: { user: true, space: true },
    });

    try {
      const { notifyReservationRejectedToUser } = require('../services/alertNotificationService');
      await notifyReservationRejectedToUser({
        reservation: updated,
        user: updated.user,
        space: updated.space,
        reason,
      });
    } catch (e) {
      console.error('No se pudo enviar email de reserva rechazada al usuario:', e);
    }

    return res.json({ message: 'Reserva rechazada', reservation: updated });
  } catch (err) {
    console.error('ERROR PATCH /reservations/:id/reject', err);
    return res.status(500).json({ message: 'Error al rechazar la reserva' });
  }
});

/**
 * PATCH /api/reservations/:id/cancel
 */
router.patch('/:id/cancel', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = req.user.userId;
    const role = req.user.role;

    if (Number.isNaN(id)) {
      return res.status(400).json({ message: 'ID de reserva inválido' });
    }

    const reservation = await prisma.reservation.findUnique({ where: { id } });
    if (!reservation) return res.status(404).json({ message: 'Reserva no encontrada' });

    if (role !== 'ADMIN' && reservation.userId !== userId) {
      return res.status(403).json({ message: 'No puedes cancelar esta reserva' });
    }

    const now = new Date();
    if (reservation.startTime <= now) {
      return res.status(400).json({ message: 'No se puede cancelar una reserva pasada' });
    }

    const updated = await prisma.reservation.update({
      where: { id },
      data: { status: 'CANCELLED' },
    });

    res.json({ message: 'Reserva cancelada', reservation: updated });
  } catch (err) {
    console.error('ERROR PATCH /reservations/:id/cancel', err);
    res.status(500).json({ message: 'Error al cancelar la reserva' });
  }
});

/**
 * POST /api/reservations
 */
router.post('/', authRequired, async (req, res) => {
  try {
    const actor = req.user || {};
    const actorId = actor.id ?? actor.userId;
    const rawRole = actor.role || actor.userRole || 'USER';
    const actorRole = rawRole === 'CLIENT' ? 'USER' : rawRole;

    const { spaceId, date, startTime, endTime, attendees } = req.body || {};

    if (!actorId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    if (!spaceId || !date || !startTime || !endTime) {
      return res.status(400).json({
        message: 'Missing required fields: spaceId, date, startTime, endTime',
        code: 'MISSING_FIELDS',
      });
    }

    // Traemos usuario real
    const user = await prisma.user.findUnique({
      where: { id: actorId },
      select: { id: true, role: true, classify: true },
    });

    if (!user) {
      return res.status(401).json({ message: 'Unauthorized user' });
    }

    // ✅ VALIDACIÓN CENTRAL (horarios, settings, solapes, límites)
    const { dateOnly, startDateTime, endDateTime, space } =
      await reservationValidationService.validateAndBuildReservation({
        userId: actorId,
        spaceId,
        date,
        startTime,
        endTime,
      });

    // Attendees (por ahora mínimo 1)
    const requestedAttendees = Number(attendees || 1);
    if (requestedAttendees < 1) {
      return res.status(400).json({
        message: 'attendees must be >= 1',
        code: 'BAD_ATTENDEES',
      });
    }

    // Capacidad
    const cap = effectiveCapacity(space);

    if (requestedAttendees > cap) {
      return res.status(409).json({
        message: `Attendees exceeds space capacity (${requestedAttendees}/${cap})`,
        code: 'CAPACITY_EXCEEDED',
      });
    }

    // Ocupación
    const occupied = await countOverlappingReservations({
      spaceId: Number(spaceId),
      date,
      startTime,
      endTime,
      excludeReservationId: null,
    });

    if (isSharedSpaceType(space.type)) {
      if (occupied + requestedAttendees > cap) {
        return res.status(409).json({
          code: 'CAPACITY_FULL',
          message: `No hay disponibilidad. ${space.name} está completo (${occupied}/${cap}).`,
        });
      }
    } else {
      if (occupied > 0) {
        return res.status(409).json({
          code: 'SPACE_UNAVAILABLE',
          message: `El espacio ${space.name} ya está reservado.`,
        });
      }
    }

    // Status inicial
    const status = computeReservationStatus({ actorRole, user });

    const reservation = await prisma.reservation.create({
      data: {
        userId: actorId,
        spaceId: Number(spaceId),
        date: dateOnly,
        startTime: startDateTime,
        endTime: endDateTime,
        status,
        attendees: requestedAttendees,
      },
      include: { user: true, space: true },
    });

    return res.status(201).json(reservation);
  } catch (err) {
    if (err instanceof reservationValidationService.ReservationValidationError) {
      return res.status(400).json({
        message: err.message,
        code: err.code,
        ...err.extra,
      });
    }

    console.error('ERROR POST /reservations', err);
    return res.status(500).json({
      message: 'Internal error creating reservation',
    });
  }
});


/**
 * GET /api/reservations/my
 */
router.get('/my', authRequired, async (req, res) => {
  try {
    const userId = req.user.userId;

    const reservations = await prisma.reservation.findMany({
      where: { userId },
      include: { space: true },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    res.json(reservations);
  } catch (err) {
    console.error('ERROR GET /reservations/my', err);
    res.status(500).json({ message: 'Error al obtener tus reservas' });
  }
});

/**
 * GET /api/reservations/space/:spaceId?from=YYYY-MM-DD&to=YYYY-MM-DD
 */
router.get('/space/:spaceId', authRequired, requireAdmin, async (req, res) => {
  try {
    const spaceId = Number(req.params.spaceId);
    const { from, to } = req.query;

    if (!from || !to) {
      return res.status(400).json({
        message: 'Debes indicar from y to en formato YYYY-MM-DD',
      });
    }

    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T23:59:59`);

    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      return res.status(400).json({ message: 'Fechas inválidas' });
    }

    const reservations = await prisma.reservation.findMany({
      where: { spaceId, date: { gte: fromDate, lte: toDate } },
      include: { user: true, space: true },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    res.json(reservations);
  } catch (err) {
    console.error('ERROR GET /reservations/space/:spaceId', err);
    res.status(500).json({ message: 'Error al obtener el calendario del espacio' });
  }
});

/**
 * GET /api/reservations
 * Todas las reservas (admin)
 */
router.get('/', authRequired, requireAdmin, async (req, res) => {
  try {
    const reservations = await prisma.reservation.findMany({
      include: { user: true, space: true },
      orderBy: [{ date: 'desc' }, { startTime: 'desc' }],
    });

    res.json(reservations);
  } catch (err) {
    console.error('ERROR GET /reservations', err);
    res.status(500).json({ message: 'Error al obtener todas las reservas' });
  }
});

/**
 * GET /api/reservations/:id
 */
router.get('/:id', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = req.user.userId;
    const role = req.user.role;

    if (Number.isNaN(id)) {
      return res.status(400).json({ message: 'ID de reserva inválido' });
    }

    const reservation = await prisma.reservation.findUnique({
      where: { id },
      include: { space: true },
    });

    if (!reservation) {
      return res.status(404).json({ message: 'Reserva no encontrada' });
    }

    if (role !== 'ADMIN' && reservation.userId !== userId) {
      return res.status(403).json({ message: 'No puedes ver esta reserva' });
    }

    res.json(reservation);
  } catch (err) {
    console.error('ERROR GET /reservations/:id', err);
    res.status(500).json({ message: 'Error al obtener la reserva' });
  }
});

/**
 * PUT /api/reservations/:id
 * Editar una reserva (usuario → solo la suya; admin → cualquiera)
 */
router.put('/:id', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = req.user.userId;
    const role = req.user.role;

    const { spaceId, date, startTime, endTime, attendees } = req.body || {};

    if (Number.isNaN(id)) {
      return res.status(400).json({ message: 'ID de reserva inválido' });
    }

    const existing = await prisma.reservation.findUnique({
      where: { id },
      include: { space: true },
    });

    if (!existing) {
      return res.status(404).json({ message: 'Reserva no encontrada' });
    }

    if (role !== 'ADMIN' && existing.userId !== userId) {
      return res.status(403).json({ message: 'No puedes editar esta reserva' });
    }

    if (existing.status === 'CANCELLED') {
      return res.status(400).json({ message: 'No se puede editar una reserva cancelada' });
    }

    const now = new Date();
    if (existing.startTime <= now) {
      return res.status(400).json({ message: 'No se puede editar una reserva pasada o en curso' });
    }

    // valida contra límites/horarios/solapes, excluyendo la propia reserva
    const {
      dateOnly,
      startDateTime,
      endDateTime,
      space,
      attendees: att,
    } = await validateAndBuildReservation({
      userId: existing.userId,
      spaceId,
      date,
      startTime,
      endTime,
      attendees: attendees ?? existing.attendees ?? 1,
      reservationIdToExclude: id,
    });

    // Si edita un USER y su classify es BAD, bloqueamos (consistencia)
    if (role !== 'ADMIN') {
      const owner = await prisma.user.findUnique({
        where: { id: existing.userId },
        select: { classify: true },
      });

      const statusDecision = resolveInitialStatus({
        actorRole: role,
        targetUserClassify: owner?.classify ?? null,
      });

      if (statusDecision === 'BLOCKED') {
        return res.status(403).json({
          message: 'Por favor comunicarse con el administrador del Coworking.',
          code: 'USER_BLOCKED',
        });
      }
    }

    // Capacidad / disponibilidad (según tipo: shared vs no-shared)
    const cap = effectiveCapacity(space);

    const occupied = await countOverlappingReservations({
      spaceId: space.id,
      date,
      startTime,
      endTime,
      excludeReservationId: id, // ✅ FIX: antes estaba reservationId (no existe)
    });

    if (isSharedSpaceType(space.type)) {
      // ✅ Para shared: ocupación + attendees no debe superar capacidad
      if (occupied + att > cap) {
        return res.status(409).json({
          ok: false,
          code: 'CAPACITY_FULL',
          message: `No hay disponibilidad. ${space.name} está completo para ese horario (${occupied}/${cap}).`,
          meta: { occupied, capacity: cap, requested: att },
        });
      }
    } else {
      // ✅ Para no-shared: con 1 solape alcanza
      if (occupied > 0) {
        return res.status(409).json({
          ok: false,
          code: 'SPACE_UNAVAILABLE',
          message: `El espacio ${space.name} ya está reservado en ese horario.`,
        });
      }
    }

    const updated = await prisma.reservation.update({
      where: { id },
      data: {
        spaceId: Number(spaceId),
        date: dateOnly,
        startTime: startDateTime,
        endTime: endDateTime,
        attendees: att, // ✅ NUEVO
      },
      include: { space: true },
    });

    return res.json({
      message: 'Reserva actualizada correctamente',
      reservation: updated,
    });
  } catch (err) {
    if (err instanceof ReservationValidationError) {
      return res.status(400).json({
        message: err.message,
        code: err.code,
        ...err.extra,
        canRequestOverride: true,
      });
    }

    console.error('ERROR PUT /reservations/:id', err);
    return res.status(500).json({ message: 'Error al actualizar la reserva' });
  }
});

/**
 * DELETE /api/reservations/:id
 * (En realidad cancela: status=CANCELLED)
 */
router.delete('/:id', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = req.user.userId;
    const role = req.user.role;

    const reservation = await prisma.reservation.findUnique({ where: { id } });

    if (!reservation) {
      return res.status(404).json({ message: 'Reserva no encontrada' });
    }

    if (role !== 'ADMIN' && reservation.userId !== userId) {
      return res.status(403).json({ message: 'No puedes cancelar esta reserva' });
    }

    const now = new Date();
    if (reservation.startTime <= now) {
      return res.status(400).json({ message: 'No se puede cancelar una reserva pasada' });
    }

    const updated = await prisma.reservation.update({
      where: { id },
      data: { status: 'CANCELLED' },
    });

    res.json({ message: 'Reserva cancelada', reservation: updated });
  } catch (err) {
    console.error('ERROR DELETE /reservations/:id', err);
    res.status(500).json({ message: 'Error al cancelar la reserva' });
  }
});

/**
 * POST /api/reservations/limit-override-request
 */
router.post('/limit-override-request', authRequired, async (req, res) => {
  try {
    const userId = req.user.userId;
    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user) {
      return res.status(404).json({ message: 'Usuario no encontrado' });
    }

    const { spaceId, date, startTime, endTime, limitCode, limitMessage } = req.body;

    if (!spaceId || !date || !startTime || !endTime) {
      return res.status(400).json({ message: 'Faltan datos para la solicitud' });
    }

    const space = await prisma.space.findUnique({
      where: { id: Number(spaceId) },
    });

    if (!space) {
      return res.status(404).json({ message: 'Espacio no encontrado' });
    }

    const limitReason = limitMessage || `Código de límite: ${limitCode || 'DESCONOCIDO'}`;

    await notifyLimitExceeded({
      user,
      space,
      date,
      startTime,
      endTime,
      limitReason,
    });

    res.json({
      message: 'Tu solicitud fue registrada. El administrador se pondrá en contacto contigo en breve.',
    });
  } catch (err) {
    console.error('ERROR POST /reservations/limit-override-request', err);
    res.status(500).json({ message: 'Error al registrar la solicitud' });
  }
});

module.exports = router;
