import { Controller, Get, Header, Param, Post } from '@nestjs/common';
import { Public } from '../common/decorators';
import { AlertsService } from './alerts.service';

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const CLOSED = page('Nothing to confirm', '<p>This alert is already over, or the link is not complete.</p>');

/**
 * The "I am on it" link of an urgent alert. The long random part of the address is the key, and it
 * works only while the alert is open. Mail programs open links by themselves, so opening the page
 * changes nothing: a person has to press the button.
 */
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Public()
  @Get(':token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async show(@Param('token') token: string): Promise<string> {
    if (!(await this.alerts.isOpenToken(token))) return CLOSED;
    return page('NetPort alert', '<p>Press the button if you are dealing with this alert. The second person is then not called.</p><form method="post"><button type="submit">I am on it</button></form>');
  }

  @Public()
  @Post(':token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async confirm(@Param('token') token: string): Promise<string> {
    return (await this.alerts.acknowledge(token)) ? page('Thank you', '<p>Confirmed. You get another message when the problem is over.</p>') : CLOSED;
  }
}
