import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TriajeService } from '../src/services/triaje.service.js';

describe('TriajeService — Clasificación Clínica y Derivación', () => {
  it('clasifica como URGENTE (rojo) ante dolor de pecho o falta de aire', async () => {
    const res = await TriajeService.evaluarPaciente({
      pacienteId: 'p-1',
      motivoPrincipal: 'Dolor de pecho intenso',
      sintomas: ['falta de aire'],
      tieneDolorPecho: true
    });

    assert.equal(res.nivelTriaje, 'URGENTE');
    assert.equal(res.colorAlerta, 'rojo');
    assert.equal(res.requiereAtencionInmediata, true);
    assert.equal(res.especialidadSugeridaId, 2);
  });

  it('clasifica como URGENTE ante lenguaje natural sin flags explícitos', async () => {
    const res = await TriajeService.evaluarPaciente({
      pacienteId: 'p-1b',
      motivoPrincipal: 'Me duele el pecho y no puedo respirar bien',
      sintomas: []
    });

    assert.equal(res.nivelTriaje, 'URGENTE');
    assert.equal(res.colorAlerta, 'rojo');
    assert.equal(res.requiereAtencionInmediata, true);
  });

  it('clasifica como MODERADO (amarillo) con fiebre >= 38.5', async () => {
    const res = await TriajeService.evaluarPaciente({
      pacienteId: 'p-2',
      motivoPrincipal: 'Fiebre y malestar general',
      sintomas: ['fiebre alta'],
      temperatura: 39.1
    });

    assert.equal(res.nivelTriaje, 'MODERADO');
    assert.equal(res.colorAlerta, 'amarillo');
    assert.equal(res.requiereAtencionInmediata, false);
  });

  it('extrae fiebre y días desde el texto sin parámetros numéricos', async () => {
    const res = await TriajeService.evaluarPaciente({
      pacienteId: 'p-2b',
      motivoPrincipal: 'Tengo fiebre de 39 y dolor de cabeza desde hace 2 días',
      sintomas: []
    });

    assert.equal(res.nivelTriaje, 'MODERADO');
    assert.equal(res.colorAlerta, 'amarillo');
    assert.equal(res.especialidadSugeridaId, 1);
  });

  it('normaliza tildes y detecta Cardiología y Pediatría correctamente', async () => {
    const cardio = await TriajeService.evaluarPaciente({
      pacienteId: 'p-2c',
      motivoPrincipal: 'Siento palpitación fuerte y presión alta',
      sintomas: []
    });
    assert.equal(cardio.nivelTriaje, 'MODERADO');
    assert.equal(cardio.especialidadSugeridaId, 2);
    assert.equal(cardio.especialidadNombre, 'Cardiología');

    const ped = await TriajeService.evaluarPaciente({
      pacienteId: 'p-2d',
      motivoPrincipal: 'Mi niño tiene erupción y tos leve',
      sintomas: []
    });
    assert.equal(ped.especialidadSugeridaId, 3);
    assert.equal(ped.especialidadNombre, 'Pediatría');
  });

  it('clasifica como LEVE (verde) y orienta a Dermatología (ID 6) por síntomas cutáneos', async () => {
    const res = await TriajeService.evaluarPaciente({
      pacienteId: 'p-3',
      motivoPrincipal: 'Mancha en la piel con picazón leve',
      sintomas: ['erupción', 'picazón']
    });

    assert.equal(res.nivelTriaje, 'LEVE');
    assert.equal(res.colorAlerta, 'verde');
    assert.equal(res.especialidadSugeridaId, 6);
    assert.equal(res.especialidadNombre, 'Dermatología');
  });
});
