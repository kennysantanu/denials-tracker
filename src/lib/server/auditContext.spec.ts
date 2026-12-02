import { describe, expect, it } from 'vitest';
import { buildEventContext, normalizeClientIp } from './auditContext';

describe('normalizeClientIp', () => {
	it('accepts valid IPv4 addresses and trims surrounding whitespace', () => {
		expect(normalizeClientIp('127.0.0.1')).toBe('127.0.0.1');
		expect(normalizeClientIp('0.0.0.0')).toBe('0.0.0.0');
		expect(normalizeClientIp('255.255.255.255')).toBe('255.255.255.255');
		expect(normalizeClientIp('203.0.113.9')).toBe('203.0.113.9');
		expect(normalizeClientIp('  198.51.100.42  ')).toBe('198.51.100.42');
	});

	it('accepts valid IPv6 addresses', () => {
		expect(normalizeClientIp('::1')).toBe('::1');
		expect(normalizeClientIp('::')).toBe('::');
		expect(normalizeClientIp('2001:db8::1')).toBe('2001:db8::1');
		expect(normalizeClientIp('fe80::')).toBe('fe80::');
		expect(normalizeClientIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(
			'2001:0db8:85a3:0000:0000:8a2e:0370:7334'
		);
		expect(normalizeClientIp('2001:DB8::ABCD')).toBe('2001:DB8::ABCD');
	});

	it('strips leading ::ffff: from IPv4-mapped IPv6 addresses', () => {
		expect(normalizeClientIp('::ffff:192.0.2.128')).toBe('192.0.2.128');
		expect(normalizeClientIp('::FFFF:10.0.0.1')).toBe('10.0.0.1');
		expect(normalizeClientIp('  ::ffff:127.0.0.1  ')).toBe('127.0.0.1');
		expect(normalizeClientIp('::ffff:999.0.0.1')).toBeNull();
		expect(normalizeClientIp('::ffff:192.0.2.1:8080')).toBeNull();
	});

	it('rejects comma-separated lists', () => {
		expect(normalizeClientIp('203.0.113.9, 10.0.0.1')).toBeNull();
		expect(normalizeClientIp('10.0.0.1,10.0.0.2')).toBeNull();
		expect(normalizeClientIp('::1, ::2')).toBeNull();
	});

	it('rejects values with internal whitespace', () => {
		expect(normalizeClientIp('10.0.0.1 10.0.0.2')).toBeNull();
		expect(normalizeClientIp('2001:db8::1\tfoo')).toBeNull();
		expect(normalizeClientIp('10.0.0.1\n10.0.0.2')).toBeNull();
	});

	it('rejects values containing ports or brackets', () => {
		expect(normalizeClientIp('192.168.1.1:8080')).toBeNull();
		expect(normalizeClientIp('[::1]:443')).toBeNull();
		expect(normalizeClientIp('[2001:db8::1]:8080')).toBeNull();
		expect(normalizeClientIp('[::1]')).toBeNull();
	});

	it('rejects garbage, out-of-range octets, CIDR notation, and malformed IPv6', () => {
		for (const bad of [
			'not-an-ip',
			'256.0.0.1',
			'192.168.1',
			'192.168.1.1.1',
			'-1.0.0.1',
			'01.2.3.4',
			'192.168.1.a',
			'10.0.0.1/24',
			'fe80::1%eth0',
			'2001:db8::1::2',
			'2001:db8:::1',
			':2001:db8::1',
			'2001:db8::1:',
			'2001:db8::12345',
			'2001:db8::g1',
			'1:2:3:4:5:6:7:8:9',
			'1:2:3:4:5:6:7::8',
			'a'.repeat(46)
		]) {
			expect(normalizeClientIp(bad), `expected ${bad} to be rejected`).toBeNull();
		}
	});

	it('returns null for null, undefined, and empty strings', () => {
		expect(normalizeClientIp(null)).toBeNull();
		expect(normalizeClientIp(undefined)).toBeNull();
		expect(normalizeClientIp('')).toBeNull();
		expect(normalizeClientIp('   ')).toBeNull();
	});
});

describe('buildEventContext', () => {
	it('extracts correlation and IP from locals', () => {
		expect(
			buildEventContext(
				{
					requestId: '11111111-2222-4333-8444-555555555555',
					clientIp: '203.0.113.9'
				},
				'user-1'
			)
		).toEqual({
			actorRef: 'user-1',
			requestId: '11111111-2222-4333-8444-555555555555',
			ipAddress: '203.0.113.9'
		});
	});

	it('defaults missing locals fields to null', () => {
		expect(buildEventContext({}, null)).toEqual({
			actorRef: null,
			requestId: null,
			ipAddress: null
		});
		expect(buildEventContext(null, 'user-2')).toEqual({
			actorRef: 'user-2',
			requestId: null,
			ipAddress: null
		});
	});
});
