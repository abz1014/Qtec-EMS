import * as engine from '../engine';
import { json, type MockHandler } from './types';

export const overviewHandler: MockHandler = ({ path }) =>
  path === '/overview' ? json(engine.overview()) : undefined;
