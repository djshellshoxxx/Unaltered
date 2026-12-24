#!/usr/bin/env python3
"""Seeded random receipts judged by the REFERENCE implementation (dev-only, never shipped).

Usage: random_receipts.py <seed> <count>
Prints one JSON object per line: a valid receipt, its merge with a second one for the same digest, and damaged copies.
"canon" is the reference's own serialisation, or null when the reference refuses the bytes.
"""
import hashlib, json, random, sys
from opentimestamps.core.notary import BitcoinBlockHeaderAttestation, PendingAttestation
from opentimestamps.core.op import OpAppend, OpPrepend, OpSHA256
from opentimestamps.core.serialize import BytesDeserializationContext, BytesSerializationContext
from opentimestamps.core.timestamp import DetachedTimestampFile, Timestamp

R = random.Random(int(sys.argv[1]))
URIS = ['https://alice.btc.calendar.opentimestamps.org', 'https://bob.btc.calendar.opentimestamps.org', 'https://Z.a-b_c:80/x.y', 'a']
HEIGHTS = [0, 1, 127, 128, 16383, 16384, 900000, 2**32 - 1]  # varuint length boundaries


def attestation():
    return PendingAttestation(R.choice(URIS)) if R.random() < .5 else BitcoinBlockHeaderAttestation(R.choice(HEIGHTS))


def operation():
    kind = R.random()
    if kind < .35:
        return OpSHA256()
    # One-byte arguments from a tiny set make merges and orderings collide.
    arg = bytes([R.randrange(3)]) if R.random() < .3 else bytes(R.randrange(256) for _ in range(R.choice([1, 2, 16, 32, 127, 128, 200])))
    return OpAppend(arg) if kind < .7 else OpPrepend(arg)


def grow(ts, depth):
    for _ in range(R.choice([0, 0, 1, 1, 2, 3])):
        ts.attestations.add(attestation())
    for _ in range(R.choice([0, 1, 1, 2, 3]) if depth else 0):
        op = operation()
        if op not in ts.ops:
            grow(ts.ops.add(op), depth - 1)
    if not ts.attestations and not ts.ops:
        ts.attestations.add(attestation())


def receipt(digest):
    dts = DetachedTimestampFile(OpSHA256(), Timestamp(digest))
    grow(dts.timestamp, R.randrange(1, 5))
    return dts


def write(dts):
    ctx = BytesSerializationContext()
    dts.serialize(ctx)
    return ctx.getbytes()


def judge(raw):
    try:
        return write(DetachedTimestampFile.deserialize(BytesDeserializationContext(raw))).hex()
    except Exception:  # Any refusal counts; the class differs between reference versions.
        return None


def damage(raw):
    out, at, kind = bytearray(raw), R.randrange(31, len(raw)), R.random()
    if kind < .5:
        out[at] = R.choice([0, 8, 255, 0xf0, 0xf1, 0x80, 0x81, R.randrange(256), out[at] ^ 1])
    elif kind < .7:
        del out[at]
    elif kind < .9:
        out.insert(at, R.choice([0, 8, 255, 0x80, R.randrange(256)]))
    else:
        out[at:at] = out[at:at + R.randrange(1, 60)]
    return bytes(out)


for i in range(int(sys.argv[2])):
    digest = hashlib.sha256(str(i).encode()).digest()
    one, two = receipt(digest), receipt(digest)
    a, b = write(one), write(two)
    print(json.dumps({'kind': 'valid', 'raw': a.hex(), 'canon': a.hex()}))
    one.timestamp.merge(two.timestamp)
    print(json.dumps({'kind': 'merge', 'raw': a.hex(), 'other': b.hex(), 'canon': write(one).hex()}))
    for _ in range(3):
        bad = damage(a)
        print(json.dumps({'kind': 'damaged', 'raw': bad.hex(), 'canon': judge(bad)}))
