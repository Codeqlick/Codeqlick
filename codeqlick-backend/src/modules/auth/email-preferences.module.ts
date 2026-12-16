import { Module } from '@nestjs/common';
import { EmailPreferencesRepository } from './email-preferences.repository.js';
import { EmailPreferencesService } from './email-preferences.service.js';

/** The personal switches of the optional emails, shared by every module that sends one. */
@Module({
  providers: [EmailPreferencesRepository, EmailPreferencesService],
  exports: [EmailPreferencesService],
})
export class EmailPreferencesModule {}
