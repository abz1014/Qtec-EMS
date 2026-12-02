import * as history from '../history';
import { json, type MockHandler } from './types';

export const eventsHandler: MockHandler = ({ path, url }) =>
  path === '/events' ? json(history.events(url.searchParams)) : undefined;
