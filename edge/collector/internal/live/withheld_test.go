package live

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

func TestWithheldTagIsPublishedWithoutValueAndComesBack(t *testing.T) {
	c := New(3)
	var seen []Entry
	c.SetObserver(func(_, _ string, e Entry) { seen = append(seen, e) })
	now := time.Now()
	v, i := 12345000.0, int64(12345000)
	key := quality.Key{Device: "d", Tag: "e"}
	c.SetWithheld(map[quality.Key]bool{key: true})
	c.Set("d", "e", Entry{Value: &v, Int: &i, Quality: model.QualityGood, Time: now})

	get, _ := c.Get("d", "e", now)
	for _, e := range []Entry{get, c.Snapshot(now)["d"]["e"], seen[0]} {
		assert.Nil(t, e.Value)
		assert.Nil(t, e.Int)
		assert.Equal(t, model.QualityConfigError, e.Quality)
	}
	assert.True(t, c.DeviceOnline("d"))

	// Released: the latest reading shows at once, with no new poll.
	c.SetWithheld(nil)
	got, _ := c.Get("d", "e", now)
	assert.Equal(t, i, *got.Int)
	assert.Equal(t, model.QualityGood, got.Quality)

	// A communication failure stays a communication failure.
	c.SetWithheld(map[quality.Key]bool{key: true})
	c.SetDeviceComm("d", model.QualityCommFail, now)
	got, _ = c.Get("d", "e", now)
	assert.Equal(t, model.QualityCommFail, got.Quality)
}
