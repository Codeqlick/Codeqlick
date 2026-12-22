import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsersService } from '../users/users.service.js';
import { AccountService } from './account.service.js';

/** Menu's paid plan is cancelled before an account is deleted (architecture 4.20, 3e). */
describe('account deletion with a paid plan', () => {
  const calls: string[] = [];
  const step = (name: string) =>
    vi.fn(async () => {
      calls.push(name);
    });
  const user = {
    id: 'u1',
    email: 'o@x.test',
    name: 'Owner',
    role: 'CLIENT',
    isActive: true,
    memberOfId: null,
    avatarKey: null,
    registeredAt: null,
    createdAt: new Date(),
  };
  /** A step that says which subscriptions it cancelled. */
  const ending = <T>(name: string, ended: T[]) =>
    vi.fn(async () => {
      calls.push(name);
      return ended;
    });
  const notices = { tell: vi.fn() };
  const menuPlan = { cancelForDeletion: ending('cancel plan', ['sub_menu']) };
  const cloud = {
    assertAccountDeletable: step('cloud check'),
    beforeAccountDeletion: step('cloud teams'),
    cancelPlansForDeletion: ending('cancel cloud plans', [
      { teamId: 't1', team: 'Solo', subscriptions: ['sub_pro'] },
    ]),
  };
  const activity = { record: step('log') };

  beforeEach(() => {
    calls.length = 0;
  });

  const self = () => {
    const service = new AccountService(
      {
        findById: vi.fn().mockResolvedValue(user),
        ownedProjects: vi.fn().mockResolvedValue(0),
        delete: step('delete'),
      } as never,
      { verify: vi.fn().mockResolvedValue(true) } as never,
      {} as never,
      {} as never,
      activity as never,
      { remove: vi.fn() } as never,
      {} as never,
      cloud as never,
      menuPlan as never,
    );
    return () => service.deleteMe('u1', 'password');
  };
  const byAdmin = () => {
    const service = new UsersService(
      {
        findById: vi.fn().mockResolvedValue(user),
        owns: vi.fn().mockResolvedValue({ projects: 0 }),
        delete: step('delete'),
      } as never,
      {} as never,
      {} as never,
      activity as never,
      {} as never,
      menuPlan as never,
      cloud as never,
      notices as never,
    );
    return () =>
      service.delete({ id: 'a1', email: 'a@x.test', name: 'Admin', role: 'ADMIN' }, 'u1');
  };

  it('cancels after every refusal and before anything is deleted', async () => {
    await self()();
    expect(calls).toEqual(['cloud check', 'cancel plan', 'cloud teams', 'log', 'delete']);
    calls.length = 0;
    await byAdmin()();
    expect(calls).toEqual(['cancel plan', 'cancel cloud plans', 'delete', 'log']);
  });

  it('tells the payer only when an admin deletes, even if a later plan fails', async () => {
    notices.tell.mockClear();
    await self()();
    expect(notices.tell).not.toHaveBeenCalled();

    await byAdmin()();
    expect(notices.tell.mock.calls.map(([told]) => told.subscriptions)).toEqual([
      ['sub_menu'],
      ['sub_pro'],
    ]);

    notices.tell.mockClear();
    cloud.cancelPlansForDeletion.mockRejectedValueOnce(new ServiceUnavailableException());
    await expect(byAdmin()()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(notices.tell).toHaveBeenCalledTimes(1);
  });

  it('deletes nothing when the plan can not be cancelled', async () => {
    for (const remove of [self(), byAdmin()]) {
      calls.length = 0;
      menuPlan.cancelForDeletion.mockRejectedValueOnce(new ServiceUnavailableException());
      await expect(remove()).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(calls).not.toContain('delete');
      expect(calls).not.toContain('cloud teams');
    }
  });

  it('an admin deletes nothing when a Cloud plan can not be cancelled', async () => {
    cloud.cancelPlansForDeletion.mockRejectedValueOnce(new ServiceUnavailableException());
    await expect(byAdmin()()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(calls).not.toContain('delete');
  });

  it("does not touch the plan when Cloud's last owner is refused", async () => {
    cloud.assertAccountDeletable.mockRejectedValueOnce(new Error('last owner'));
    await expect(self()()).rejects.toThrow('last owner');
    expect(calls).toEqual([]);
  });
});
