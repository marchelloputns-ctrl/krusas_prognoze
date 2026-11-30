"""Publish the azimuth and calibrated reflectivity gates needed by the MESH viewer."""

from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

import numpy as np
from osgeo import gdal

MAX_RANGE = 125_000  # The browser only offers the experimental product within 120 km.
MISSING = -32768
BELOW_DETECTION = -32767


def attrs(group):
    return {item.GetName(): item.Read() for item in group.GetAttributes()}


def radar_time(metadata, prefix=""):
    return datetime.strptime(
        metadata[prefix + "date"] + metadata[prefix + "time"], "%Y%m%d%H%M%S"
    ).replace(tzinfo=timezone.utc)


def prepare_volume(source, destination, expected):
    gdal.UseExceptions()
    file = gdal.OpenEx(source, gdal.OF_MULTIDIM_RASTER)
    root = file.GetRootGroup()
    metadata = attrs(root.OpenGroup("what"))
    site = attrs(root.OpenGroup("where"))
    version = re.fullmatch(r"H5rad 2\.(\d+)", metadata["version"])
    nominal = radar_time(metadata)
    if metadata["object"] != "PVOL" or not version or abs((nominal - expected).total_seconds()) > 300:
        raise ValueError("Unexpected ODIM volume or timestamp")
    lat, lon, altitude = (float(site[key]) for key in ("lat", "lon", "height"))
    if not (58.45 < lat < 58.52 and 25.48 < lon < 25.57 and 0 <= altitude < 400):
        raise ValueError("Unexpected Sürgavere station position")
    sweeps = []
    payload = bytearray()

    for name in root.GetGroupNames():
        if not re.fullmatch(r"dataset\d+", name):
            continue
        scan = root.OpenGroup(name)
        scan_what = attrs(scan.OpenGroup("what"))
        if scan_what["product"] != "SCAN" or abs((radar_time(scan_what, "start") - nominal).total_seconds()) > 300:
            continue
        geometry = attrs(scan.OpenGroup("where"))
        angle = float(geometry["elangle"])
        rays, bins = (int(geometry[key]) for key in ("nrays", "nbins"))
        step, start = (float(geometry[key]) for key in ("rscale", "rstart"))
        if int(version.group(1)) < 4:
            start *= 1000
        if not (0 <= angle <= 25 and 300 <= rays <= 1440 and 1 <= bins <= 3000 and 0 <= start < MAX_RANGE and 50 <= step <= 2000):
            continue
        ray_geometry = scan.OpenGroup("how")
        if not ray_geometry:
            continue
        ray_attrs = attrs(ray_geometry)
        azimuths = np.asarray([ray_attrs.get("startazA", []), ray_attrs.get("stopazA", [])], dtype=float)
        if azimuths.shape != (2, rays) or not np.isfinite(azimuths).all():
            continue

        for field in scan.GetGroupNames():
            if not re.fullmatch(r"data\d+", field):
                continue
            data = scan.OpenGroup(field)
            settings = attrs(data.OpenGroup("what"))
            if settings.get("quantity") != "DBZH":
                continue
            gain, offset, nodata, undetect = (float(settings[key]) for key in ("gain", "offset", "nodata", "undetect"))
            if not (np.isfinite([gain, offset, nodata, undetect]).all() and gain > 0 and nodata != undetect):
                break
            used = min(bins, int(np.ceil((MAX_RANGE - start) / step)))
            raster = data.OpenMDArray("data")
            if tuple(d.GetSize() for d in raster.GetDimensions()) != (rays, bins):
                break
            raw = raster.ReadAsArray(array_start_idx=[0, 0], count=[rays, used])
            dbz = raw.astype(np.float64) * gain + offset
            gates = np.full((rays, used), MISSING, dtype="<i2")
            valid = np.isfinite(dbz) & (dbz >= -40) & (dbz <= 100) & (raw != nodata)
            gates[valid] = np.rint(dbz[valid] * 100).astype("<i2")
            gates[raw == undetect] = BELOW_DETECTION
            sweeps.append({
                "elevation": angle, "start": start, "step": step, "bins": used,
                "startAzimuths": azimuths[0].tolist(), "stopAzimuths": azimuths[1].tolist(),
                "offset": len(payload),
            })
            payload.extend(gates.tobytes())
            break

    if len({sweep["elevation"] for sweep in sweeps}) < 3 or len(payload) > 8_000_000:
        raise ValueError("Not enough usable calibrated DBZH sweeps or volume too large")
    asset = nominal.strftime("sur-%Y%m%dT%H%M%S.bin")
    (destination / asset).write_bytes(payload)
    (destination / "mesh.json").write_text(json.dumps({
        "observedAt": nominal.isoformat().replace("+00:00", "Z"), "station": "Sürgavere",
        "lat": lat, "lon": lon, "altitude": altitude, "asset": asset,
        "sweeps": sorted(sweeps, key=lambda sweep: sweep["elevation"]),
    }, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    prepare_volume(sys.argv[1], Path(sys.argv[2]), datetime.fromisoformat(sys.argv[3].replace("Z", "+00:00")))
