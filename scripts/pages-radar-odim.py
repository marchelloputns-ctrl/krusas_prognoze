"""Convert the georeferenced DBZH raster in a public ODIM HDF5 file."""

from datetime import datetime, timezone
from math import isfinite
import re
import sys

import numpy as np
from osgeo import gdal, osr


NODATA = -9999000.0
UNDETECT = -9998999.0
OPERA_PROJECTION = "+proj=laea +lat_0=55 +lon_0=10 +x_0=1950000 +y_0=-2100000 +ellps=WGS84 +units=m +no_defs"


def decode(source_path, target_path, expected_time, provider="opera"):
    gdal.UseExceptions()
    container = gdal.Open(source_path)
    metadata = container.GetMetadata()
    reserve = provider == "kaia"
    if metadata.get("what_object") not in (("IMAGE", "COMP", "CVOL", "SCAN") if reserve else ("COMP",)):
        raise ValueError("Unexpected ODIM object: " + str(metadata.get("what_object")))

    nominal = datetime.strptime(metadata["what_date"] + metadata["what_time"], "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    expected = datetime.fromisoformat(expected_time.replace("Z", "+00:00"))
    if abs((nominal - expected).total_seconds()) > (300 if reserve else 0):
        raise ValueError("ODIM nominal time does not match the source filename")

    rasters = container.GetSubDatasets()
    # Legacy national ODIM files put the band calibration in dataset/what.
    if not rasters:
        rasters = [(f'HDF5:"{source_path}"://dataset1/data1/data', "")]
    fields = []
    for raster_name, _ in sorted(rasters, key=lambda item: [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", item[0])]):
        path = raster_name.rsplit("://", 1)[-1]
        if not path.endswith("/data"):
            continue
        groups = path[:-5].split("/")
        for length in range(len(groups), 0, -1):
            prefix = "_".join(groups[:length]) + "_what_"
            if metadata.get(prefix + "quantity", "").strip() == "DBZH":
                fields.append((raster_name, groups[0], prefix))
                break
        if fields and not reserve:
            break
    if not fields:
        quantities = [f"{key}={value}" for key, value in metadata.items() if key.endswith("_what_quantity")]
        raise ValueError("ODIM DBZH raster was not found. " + "; ".join(quantities[:8]) + " · " + "; ".join(name.rsplit('://', 1)[-1] for name, _ in rasters[:8]))
    raster_name, dataset, _ = fields[0]
    product = metadata.get(f"{dataset}_what_product", "").strip()
    if product not in (("CAPPI", "PCAPPI", "MAX", "PPI") if reserve else ("MAX",)):
        raise ValueError("Unexpected ODIM DBZH product: " + str(product))

    raster = gdal.Open(raster_name)
    geography = metadata if "where_xsize" in metadata else {
        key[len(dataset)+1:]: value for key, value in metadata.items() if key.startswith(dataset + "_where_")
    }
    cols, rows = int(geography["where_xsize"]), int(geography["where_ysize"])
    if (cols, rows) != (raster.RasterXSize, raster.RasterYSize) or not 0 < cols * rows <= 20_000_000:
        raise ValueError("Invalid ODIM grid dimensions")
    projection = geography["where_projdef"]
    if not re.fullmatch(r"\+[-\w.+= ]+", projection) or (not reserve and "+proj=laea" not in projection.split()):
        raise ValueError("Unexpected OPERA projection")
    geographic = osr.SpatialReference()
    geographic.ImportFromEPSG(4326)
    geographic.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    projected = osr.SpatialReference()
    projected.ImportFromProj4(projection)
    projected.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transform = osr.CoordinateTransformation(geographic, projected)
    dx, dy = float(geography["where_xscale"]), float(geography["where_yscale"])
    if "where_UL_lon" in geography:
        origin_x, origin_y, _ = transform.TransformPoint(float(geography["where_UL_lon"]), float(geography["where_UL_lat"]))
    else:
        origin_x, bottom, _ = transform.TransformPoint(float(geography["where_LL_lon"]), float(geography["where_LL_lat"]))
        origin_y = bottom + rows * dy
    if not all(isfinite(n) for n in (origin_x, origin_y, dx, dy)) or not (dx > 0 and dy > 0):
        raise ValueError("Invalid ODIM grid geometry")

    dbz = np.full((rows, cols), NODATA, dtype=np.float32)
    layers = 0
    for name, layer, prefix in fields:
        raster_layer = raster if name == raster_name else gdal.Open(name)
        if (raster_layer.RasterXSize, raster_layer.RasterYSize) != (cols, rows):
            continue
        if any(
            metadata.get(f"{layer}_{key}", value) != value
            for key, value in geography.items() if key.startswith("where_")
        ):
            continue
        scale, offset, nodata, undetect = (float(metadata[prefix + key]) for key in ("gain", "offset", "nodata", "undetect"))
        if not all(isfinite(n) for n in (scale, offset)) or scale <= 0:
            raise ValueError("Invalid ODIM reflectivity calibration")
        raw = raster_layer.ReadAsArray()
        values = raw.astype(np.float32) * scale + offset
        values[raw == undetect] = UNDETECT
        values[(raw == nodata) | ~np.isfinite(values)] = NODATA
        np.maximum(dbz, values, out=dbz)
        layers += 1
    if not layers:
        raise ValueError("No aligned DBZH raster layers")

    options = ["TILED=YES", "COMPRESS=DEFLATE", "PREDICTOR=3"]
    driver = gdal.GetDriverByName("MEM" if reserve else "GTiff")
    result = driver.Create("" if reserve else target_path, cols, rows, 1, gdal.GDT_Float32, options=[] if reserve else options)
    result.SetGeoTransform((origin_x, dx, 0, origin_y, 0, -dy))
    result.SetSpatialRef(projected)
    result.SetMetadata({
        "date": nominal.strftime("%Y%m%d"),
        "time": nominal.strftime("%H%M%S"),
        "object": "COMP",
        "product": "MAX" if layers > 1 else product,
        "prodname": f"Sürgavere DBZH · {layers} ODIM layers" if reserve else "OPERA maximum reflectivity composite · ODIM HDF5",
    })
    output = result.GetRasterBand(1)
    output.SetDescription("DBZH")
    output.SetNoDataValue(NODATA)
    output.SetMetadataItem("undetect", str(UNDETECT))
    output.WriteArray(dbz)
    result.FlushCache()
    if reserve:
        # Preserve the original samples with nearest-neighbour mapping onto a projected grid.
        warped = gdal.Warp(
            target_path, result, dstSRS=OPERA_PROJECTION, xRes=dx, yRes=dy,
            resampleAlg="near", srcNodata=NODATA, dstNodata=NODATA, creationOptions=options,
        )
        warped.SetMetadata(result.GetMetadata())
        target_band = warped.GetRasterBand(1)
        target_band.SetDescription("DBZH")
        target_band.SetMetadataItem("undetect", str(UNDETECT))
        warped.FlushCache()


if __name__ == "__main__":
    decode(*sys.argv[1:])
