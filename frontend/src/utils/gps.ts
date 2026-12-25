/** GPS fix for attendance punches. Check-in and check-out both need one; no punch is sent without it. */
export type GPSLocation = {
  latitude: number;
  longitude: number;
  accuracy: number;
};

/**
 * Get the user's current GPS location.
 *
 * GPS is mandatory for both check-in and check-out.
 * The attendance API is never called if location cannot be obtained.
 */
export const getCurrentGPSLocation = (): Promise<GPSLocation> => {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(
        new Error(
          'Geolocation is not supported by this browser. Please use a browser that supports location access.'
        )
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;

        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          !Number.isFinite(accuracy)
        ) {
          reject(
            new Error(
              'Your browser returned an invalid GPS location. Please try again.'
            )
          );
          return;
        }

        resolve({
          latitude,
          longitude,
          accuracy,
        });
      },
      (error) => {
        switch (error.code) {
          case error.PERMISSION_DENIED:
            reject(
              new Error(
                'Location permission was denied. Please allow location access in your browser and try again.'
              )
            );
            break;

          case error.POSITION_UNAVAILABLE:
            reject(
              new Error(
                'Your location could not be determined. Please check your device location/GPS settings and try again.'
              )
            );
            break;

          case error.TIMEOUT:
            reject(
              new Error(
                'Getting your GPS location timed out. Please try again.'
              )
            );
            break;

          default:
            reject(
              new Error(
                'Unable to get your current GPS location. Please try again.'
              )
            );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );
  });
};
