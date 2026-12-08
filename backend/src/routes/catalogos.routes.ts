import { Router } from 'express';
import { CatalogosController } from '../controllers/catalogos.controller.js';
import { autenticacionOpcional, requerirRoles } from '../middlewares/auth.middleware.js';

const router = Router();

// Lectura unificada de catálogos clínicos (Admin con ?incluirInactivos=1 ve también inactivos)
router.get('/', autenticacionOpcional, CatalogosController.listar);

// Horarios médicos
router.post('/horarios', requerirRoles(['ADMINISTRADOR']), CatalogosController.crearHorario);
router.patch('/horarios/:id', requerirRoles(['ADMINISTRADOR']), CatalogosController.actualizarHorario);
router.delete('/horarios/:id', requerirRoles(['ADMINISTRADOR']), CatalogosController.eliminarHorario);

// Especialidades médicas (solo activables cuando cuentan con al menos un médico activo)
router.post('/especialidades', requerirRoles(['ADMINISTRADOR']), CatalogosController.crearEspecialidad);
router.patch('/especialidades/:id', requerirRoles(['ADMINISTRADOR']), CatalogosController.actualizarEspecialidad);

// Consultorios
router.post('/consultorios', requerirRoles(['ADMINISTRADOR']), CatalogosController.crearConsultorio);
router.patch('/consultorios/:id', requerirRoles(['ADMINISTRADOR']), CatalogosController.actualizarConsultorio);

// Médicos
router.post('/medicos', requerirRoles(['ADMINISTRADOR']), CatalogosController.crearMedico);
router.patch('/medicos/:id', requerirRoles(['ADMINISTRADOR']), CatalogosController.actualizarMedico);

export default router;
